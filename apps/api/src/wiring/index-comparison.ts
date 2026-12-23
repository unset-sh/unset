// Compares the index with members' own PDSes: Tap never reports some deletes (indigo #1561), and what it lost while it
// was away it does not know. Everyone is compared once a day, at start and after Tap was away; one account after Tap
// read its repo again. A PDS that does not answer leaves the rows as they are until the next time, and the
// page job asks about the member's page.
import type { IndexWriter } from "../libs/postgres/appview-ingest.ts";
import type { LeftRepos } from "../libs/postgres/left-repos.ts";
import type { PublicRepos } from "../libs/atproto/pds/page-store.ts";
import { type PublicRepo, readPublicRepo } from "../libs/atproto/pds/public-repo.ts";
import { type Did, parseDid } from "../shared/identity/index.ts";
import type { Logger } from "../shared/log/index.ts";
import type { JobsWiring } from "./jobs.ts";

/** The run that has everyone compared. */
const EVERYONE = "everyone";
/** Accounts of a run over everyone read at once. */
const PAGE = 100;
/** A repo that is written to while it is read is read again at once, this often. */
const READS = 3;
/** How long one run may take, comparing an account included. */
const RUN_MS = 5 * 60_000;

/** How long noting the last account asked for may take. */
const NOTE_MS = 3_000;

/** `moved`: the account went to another PDS while it was read. */
type Read = PublicRepo | { readonly ok: false; readonly reason: "moved" };

type Limit = Parameters<IndexWriter["compare"]>[4];

type ComparisonDeps = {
  readonly log: Logger;
  readonly writer: Pick<
    IndexWriter,
    "accounts" | "reached" | "reach" | "collectionsOf" | "missing" | "compare" | "pageAfter"
  >;
  readonly left: Pick<LeftRepos, "readAgain">;
  readonly publicRepos: PublicRepos;
  /** Has a member's page looked at, which no comparison could vouch for. */
  readonly doubt: (did: Did) => Promise<void>;
};

export function createIndexComparison({ log, writer, left, publicRepos, doubt }: ComparisonDeps) {
  async function read(did: Did, collections: readonly string[], signal: AbortSignal): Promise<Read> {
    let repo: PublicRepo = { ok: false, reason: "unavailable" };
    try {
      const pds = await publicRepos.pdsOf(did, { signal });
      for (let times = 0; times < READS; times++) {
        signal.throwIfAborted();
        repo = await readPublicRepo(publicRepos.fetch, pds, did, collections, signal);
        if (repo.ok || repo.reason !== "changed") break;
      }
      // Asked last, right before anything is removed: a PDS the account has left is no witness of what is deleted.
      if (repo.ok && (await publicRepos.pdsOf(did, { signal })).href !== pds.href)
        return { ok: false, reason: "moved" };
    } catch {
      signal.throwIfAborted();
      return { ok: false, reason: "unavailable" };
    }
    return repo;
  }

  /** Whether the index has the account's page as its PDS does now, or has nothing of it at all. */
  async function compared(did: Did, signal: AbortSignal): Promise<boolean> {
    const limit = { signal, until: performance.now() + RUN_MS };
    const collections = await writer.collectionsOf(did, limit);
    if (collections.length === 0) return true;
    const repo = await read(did, collections, signal);
    signal.throwIfAborted();
    if (!repo.ok) {
      log.info("index.compare_failed", { reason: repo.reason });
      return false;
    }
    // Tap sends what is missing once it reads the repo from the start. Asked for before anything goes: were this cut off
    // after the account's last row went, nothing would lead back to it.
    const missing = await writer.missing(did, collections, repo.records, limit);
    signal.throwIfAborted();
    if (missing > 0) {
      await left.readAgain(did);
      log.info("index.records_missing", { count: missing });
    }
    const { removed, corrected } = await writer.compare(did, repo.rev, collections, repo.records, limit);
    if (removed + corrected > 0) log.info("index.corrected", { count: removed + corrected });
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

export function wireIndexComparison(deps: ComparisonDeps, jobs: JobsWiring) {
  const compare = createIndexComparison(deps);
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
    await askFor(reached ?? "", undefined, limit);
    if (reached !== undefined) await askFor("", reached, limit);
    await deps.writer.reach(undefined, limit);
  }
  const started = jobs?.start({
    name: "index-compare",
    timeoutMs: RUN_MS,
    // One PDS that does not answer holds one of them up.
    concurrency: 2,
    sweeps: [{ id: EVERYONE, cron: "0 5 * * *" }],
    run: async (id, signal) => {
      signal.throwIfAborted();
      if (id !== EVERYONE) {
        const did = parseDid(id);
        return did === null ? undefined : compare(did, signal);
      }
      await passOver(signal);
    },
  });
  // The next daily run finds what the queue did not take.
  // ast-grep-ignore: no-silent-catch
  const ask = (id: string) => void started?.enqueue(id).catch(() => undefined);
  return { everyone: () => ask(EVERYONE), one: ask };
}
