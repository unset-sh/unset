// Compares the index with members' own PDSes: Tap never reports some deletes (indigo #1561), and what it lost while it
// was away it does not know. Everyone is compared once a day, at start and after Tap's channel opened, with a wait
// before the last of these (libs/postgres/comparison-pass.ts); one account once whoever reads Tap, this process or
// another, has noted it in Postgres: Tap read its repo again, sent a record of it that may be deleted since, or sent an
// event that could not be stored. A PDS that does not answer leaves the rows as they are until the next time, and the
// page job asks about the member's page.
import type { IndexWriter, Limit } from "../postgres/appview-ingest.ts";
import type { ComparisonDue } from "../postgres/comparison-due.ts";
import type { ComparisonPass } from "../postgres/comparison-pass.ts";
import type { LeftRepos } from "../postgres/left-repos.ts";
import type { PublicRepos } from "../atproto/pds/page-store.ts";
import { PUBLIC_RECORDS } from "./public-records.ts";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import {
  AT_ONCE,
  confirmWaiting,
  DUE,
  type InTurn,
  LOOK,
  type Looks,
  LOOKS,
  readFrom,
  RUN_MS,
  serverTurns,
} from "./index-reads.ts";
import type { Jobs } from "../valkey/jobs.ts";

/** The run that has everyone compared. */
const EVERYONE = "everyone";
/** Begins the id of the run that notes a pass is over. It comes behind the pass's last account in the queue. */
const END = "end ";
/** Accounts of a run over everyone read at once. */
const PAGE = 100;
/** How long noting the last account asked for may take. */
const NOTE_MS = 3_000;

type ComparisonDeps = {
  readonly log: Logger;
  readonly writer: Pick<
    IndexWriter,
    "accounts" | "reached" | "reach" | "collectionsOf" | "missing" | "compare" | "pageAfter" | "distrust"
  >;
  readonly due: ComparisonDue;
  readonly passes: ComparisonPass;
  readonly left: Pick<LeftRepos, "readAgain">;
  readonly publicRepos: PublicRepos;
  /** Whether Tap listens to the server the account is on now. */
  readonly covered: (did: Did) => Promise<boolean>;
  /** Whether the account is of a member of ours, all of whose public records the index should have. */
  readonly isOurs: (did: Did) => Promise<boolean>;
  /** Has a member's page looked at, which no comparison could vouch for. */
  readonly doubt: (did: Did) => Promise<void>;
};

export function createIndexComparison(deps: ComparisonDeps) {
  const { log, writer, due, passes, left, publicRepos, covered, isOurs, doubt } = deps;
  /** Whether the index has the account's page as its PDS does now, or has nothing of it at all. */
  async function compared(did: Did, signal: AbortSignal): Promise<boolean> {
    const limit = { signal, until: performance.now() + RUN_MS };
    if (!(await covered(did))) {
      await writer.distrust(did, limit);
      return false;
    }
    const version = await due.version(did, limit);
    const here = await writer.collectionsOf(did, limit);
    // Also those of which the index has nothing: a first record Tap lost leaves no other trace.
    const collections = (await isOurs(did)) ? [...new Set([...here, ...PUBLIC_RECORDS.keys()])] : here;
    if (collections.length === 0) {
      await due.settle(did, version, limit);
      return true;
    }
    const repo = await readFrom(publicRepos, did, collections, signal);
    signal.throwIfAborted();
    if (!repo.ok) {
      log.info("index.compare_failed", { reason: repo.reason });
      // A repo too large to list whole can still say whether it has a few records. The account stays due, and soon where
      // that got on.
      if (version !== undefined && (await confirmWaiting(deps, did, version, limit)) === "some")
        await due.settle(did, version, limit, true);
      return false;
    }
    // Tap sends what is missing once it reads the repo from the start. Asked for before anything goes: were this cut off
    // after the account's last row went, nothing would lead back to it.
    const missing = await writer.missing(did, repo.records, limit);
    signal.throwIfAborted();
    if (missing > 0) {
      await left.readAgain(did);
      log.info("index.records_missing", { count: missing });
    }
    const { removed, corrected } = await writer.compare(did, repo.rev, collections, repo.records, limit, version);
    if (removed + corrected > 0) log.info("index.corrected", { count: removed + corrected });
    const count = removed + corrected + missing;
    if (count > 0) await passes.putRight(count, limit);
    await due.settle(did, version, limit);
    return !(await writer.pageAfter(did, repo.rev, limit));
  }

  return async function compare(did: Did, signal: AbortSignal): Promise<void> {
    let vouched = false;
    try {
      vouched = await compared(did, signal);
    } finally {
      if (!vouched) await doubt(did);
    }
  };
}

/** `ownHosts`: the hosts of our own PDS (`serverTurns`). `looks`: when it looks for accounts due, `LOOKS` unless given. */
export function startIndexComparison(
  deps: ComparisonDeps & { readonly ownHosts: readonly string[]; readonly looks?: Looks },
  jobs: Jobs | undefined,
) {
  const compare = createIndexComparison(deps);
  const inTurn: InTurn = serverTurns(deps.publicRepos, deps.ownHosts, async (did) => started?.enqueue(did));
  /** Asks for the accounts after `after`, up to `upTo`. Each the queue took is noted, so the next run begins behind it. */
  async function askFor(after: string, upTo: string | undefined, limit: Limit): Promise<void> {
    for (let from = after; ;) {
      const dids = await deps.writer.accounts(from, PAGE, limit, upTo);
      for (const did of dids) {
        limit.signal.throwIfAborted();
        await started?.enqueue(did);
        // Also when the run's time went by meanwhile, or a run that short would begin here for ever.
        await deps.writer.reach(did, { signal: new AbortController().signal, until: performance.now() + NOTE_MS });
      }
      const last = dids.at(-1);
      if (last === undefined || dids.length < PAGE) return;
      from = last;
    }
  }
  /**
   * Asks for everyone once, beginning behind the last account asked for when the run before was cut off, and coming
   * round to it. Runs that are all cut off go round as well, so everybody's turn comes.
   */
  async function passOver(signal: AbortSignal): Promise<void> {
    const limit = { signal, until: performance.now() + RUN_MS };
    const reached = await deps.writer.reached(limit);
    const name = await deps.passes.begin(reached !== undefined, limit);
    await askFor(reached ?? "", undefined, limit);
    if (reached !== undefined) await askFor("", reached, limit);
    await deps.writer.reach(undefined, limit);
    await started?.enqueue(`${END}${name}`);
  }
  /** Has the pass that is wanted begun once it may, whichever copy of the API looks first. */
  async function askIfWanted(limit: Limit): Promise<void> {
    if (await deps.passes.mayBegin(limit)) await started?.enqueue(EVERYONE);
  }
  /** The accounts this copy of the API is reading. */
  const reading = new Set<Promise<unknown>>();
  async function read(did: Did, signal: AbortSignal): Promise<void> {
    const work = inTurn(did, signal, () => compare(did, signal));
    reading.add(work);
    try {
      await work;
    } finally {
      reading.delete(work);
    }
  }
  async function noteEnd(name: string, limit: Limit): Promise<void> {
    // The pass's last ones were taken before this and may not be done.
    await Promise.allSettled(reading);
    const done = await deps.passes.end(name, limit);
    if (done !== undefined) deps.log.info("index.pass_done", done);
  }
  async function askForDue(signal: AbortSignal): Promise<void> {
    const limit = { signal, until: performance.now() + RUN_MS };
    await askIfWanted(limit);
    for (const did of await deps.due.claim(LOOK, limit)) {
      signal.throwIfAborted();
      await started?.enqueue(did);
    }
  }
  const started = jobs?.start({
    name: "index-compare",
    timeoutMs: RUN_MS,
    concurrency: AT_ONCE,
    sweeps: [
      { id: EVERYONE, cron: "0 5 * * *" },
      { id: DUE, ...(deps.looks ?? LOOKS) },
    ],
    run: async (id, signal) => {
      signal.throwIfAborted();
      if (id === DUE) return askForDue(signal);
      if (id === EVERYONE) return passOver(signal);
      if (id.startsWith(END)) return noteEnd(id.slice(END.length), { signal, until: performance.now() + RUN_MS });
      const did = parseDid(id);
      if (did !== null) await read(did, signal);
    },
  });
  /** Everyone is to be compared: at once, or when the wait after the last pass is over. */
  async function everyone(): Promise<void> {
    const limit = { signal: new AbortController().signal, until: performance.now() + NOTE_MS };
    try {
      await deps.passes.want(limit);
      await askIfWanted(limit);
    } catch {
      // Noted or not, the daily pass comes; once noted, the next look finds it.
      deps.log.warn("index.compare_failed", { reason: "pass_unasked" });
    }
  }
  return { everyone };
}
