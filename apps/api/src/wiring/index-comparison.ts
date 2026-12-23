// Compares the index with members' own PDSes: Tap never reports some deletes (indigo #1561), and what it lost while it
// was away it does not know. Everyone is compared once a day, at start and after Tap was away; one account after Tap
// read its repo again. A PDS that does not answer leaves the rows as they are until the next time.
import type { IndexWriter } from "../libs/postgres/appview-ingest.ts";
import type { LeftRepos } from "../libs/postgres/left-repos.ts";
import type { PublicRepos } from "../libs/atproto/pds/page-store.ts";
import { type PublicRepo, readPublicRepo } from "../libs/atproto/pds/public-repo.ts";
import { type Did, parseDid } from "../shared/identity/index.ts";
import type { Logger } from "../shared/log/index.ts";
import type { JobsWiring } from "./jobs.ts";

/** The run that has everyone compared. */
const EVERYONE = "everyone";
const PAGE = 500;
/** A repo that is written to while it is read is read again at once, this often. */
const READS = 3;
/** How long one run may take, comparing an account included. */
const RUN_MS = 5 * 60_000;

/** `moved`: the account went to another PDS while it was read. */
type Read = PublicRepo | { readonly ok: false; readonly reason: "moved" };

type ComparisonDeps = {
  readonly log: Logger;
  readonly writer: Pick<IndexWriter, "accounts" | "collectionsOf" | "compare">;
  readonly left: Pick<LeftRepos, "readAgain">;
  readonly publicRepos: PublicRepos;
};

export function createIndexComparison({ log, writer, left, publicRepos }: ComparisonDeps) {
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

  return async function compare(did: Did, signal: AbortSignal): Promise<void> {
    const limit = { signal, until: performance.now() + RUN_MS };
    const collections = await writer.collectionsOf(did, limit);
    if (collections.length === 0) return;
    const repo = await read(did, collections, signal);
    signal.throwIfAborted();
    if (!repo.ok) return log.info("index.compare_failed", { reason: repo.reason });
    const { removed, corrected, missing } = await writer.compare(did, repo.rev, collections, repo.records, limit);
    if (removed + corrected > 0) log.info("index.corrected", { count: removed + corrected });
    if (missing === 0) return;
    // Tap sends them again once it reads the repo from the start.
    signal.throwIfAborted();
    await left.readAgain(did);
    log.info("index.records_missing", { count: missing });
  };
}

export function wireIndexComparison(deps: ComparisonDeps, jobs: JobsWiring) {
  const compare = createIndexComparison(deps);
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
      const limit = { signal, until: performance.now() + RUN_MS };
      for (let after = ""; ;) {
        const dids = await deps.writer.accounts(after, PAGE, limit);
        for (const did of dids) {
          signal.throwIfAborted();
          await started?.enqueue(did);
        }
        const last = dids.at(-1);
        if (last === undefined || dids.length < PAGE) return;
        after = last;
      }
    },
  });
  // The next daily run finds what the queue did not take.
  // ast-grep-ignore: no-silent-catch
  const ask = (id: string) => void started?.enqueue(id).catch(() => undefined);
  return { everyone: () => ask(EVERYONE), one: ask };
}
