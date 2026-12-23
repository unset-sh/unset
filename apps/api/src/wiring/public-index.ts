// The index of public records kept by the API itself: it reads Tap's channel when it is this copy's turn, and compares
// the index with members' PDSes. Off without TAP_URL; the process src/indexer.ts then reads the channel. It has the
// login of role `indexer` for this alone, so what answers requests cannot write the index.
import { createIndexWriter } from "../libs/postgres/appview-ingest.ts";
import { connectionOf } from "../libs/postgres/config.ts";
import { createPageChanges } from "../libs/postgres/page-changes.ts";
import { createPool } from "../libs/postgres/pool.ts";
import { wireIndexComparison } from "./index-comparison.ts";
import { createIndexReader } from "./index-reader.ts";
import type { JobsWiring } from "./jobs.ts";
import { wirePublicRepos } from "./public-repos.ts";
import type { Stores } from "./stores.ts";

export function wirePublicIndex(
  { config, log, pool: requests, guard, identity }: Pick<Stores, "config" | "log" | "pool" | "guard" | "identity">,
  jobs: JobsWiring,
) {
  const { TAP_URL, TAP_ADMIN_PASSWORD, PG_INDEXER_PASSWORD } = config;
  // config.ts holds all three or none.
  if (TAP_URL === undefined || TAP_ADMIN_PASSWORD === undefined || PG_INDEXER_PASSWORD === undefined) return undefined;
  const connection = {
    ...connectionOf(config),
    username: config.PG_INDEXER_USER,
    password: PG_INDEXER_PASSWORD.reveal(),
  };
  // Three of the role's ten connections for each copy of the API.
  const poolOf = (max: number) =>
    createPool({ connection, service: "indexer", max, connectTimeoutS: config.PG_CONNECT_TIMEOUT_S });
  const [pool, lockPool] = [poolOf(2), poolOf(1)];
  const comparison = wireIndexComparison(
    {
      log,
      writer: createIndexWriter(pool),
      publicRepos: wirePublicRepos(guard, identity).publicRepos,
      // Whether a member is signed in is not the indexer's to read.
      doubt: createPageChanges(requests).doubt,
    },
    jobs,
  );
  const reader = createIndexReader({
    log,
    guard,
    pool,
    lockPool,
    url: new URL(TAP_URL),
    password: TAP_ADMIN_PASSWORD.reveal(),
    onReturn: comparison.everyone,
    onReread: comparison.one,
  });
  const stopping = new AbortController();
  const running = reader.run(stopping.signal);
  return {
    /** For the health answer: whether this copy reads, for how long Tap has been silent, how many events cannot be stored. */
    counts: () => ({
      indexReader: Number(reader.reading()),
      indexSilentS: reader.silentS(),
      indexFailing: reader.failing(),
    }),
    /** Ends the reading once the event in hand is stored. Jobs still use the pool: stop them first. */
    async stop(): Promise<void> {
      stopping.abort();
      await running;
      await Promise.all([pool.close({ timeout: 0 }), lockPool.close({ timeout: 0 })]);
    },
  };
}
