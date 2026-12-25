// The index of public records as the API keeps it. By itself it only has records confirmed that may be deleted since
// (index-confirmation.ts). With PG_INDEXER_PASSWORD it compares the whole index with members' PDSes instead;
// with TAP_URL as well it also reads Tap's channel when it is this copy's turn, and without it the process
// src/indexer.ts does. It has the login of role `indexer` for this alone, so what answers requests cannot write the index.
import { createStandings } from "../libs/postgres/authorizer.ts";
import { createIndexWriter } from "../libs/postgres/appview-ingest.ts";
import { createComparisonDue } from "../libs/postgres/comparison-due.ts";
import { createComparisonPass } from "../libs/postgres/comparison-pass.ts";
import { connectionOf } from "../libs/postgres/config.ts";
import { createLeftRepos } from "../libs/postgres/left-repos.ts";
import { createPageChanges } from "../libs/postgres/page-changes.ts";
import { createPool } from "../libs/postgres/pool.ts";
import { wireIndexComparison } from "../libs/tap/index-comparison.ts";
import { wireIndexConfirmation } from "../libs/tap/index-confirmation.ts";
import { createIndexReader } from "../libs/tap/index-reader.ts";
import { LOOKS, type Looks } from "../libs/tap/index-reads.ts";
import type { JobsWiring } from "./jobs.ts";
import { wirePublicRepos } from "./public-repos.ts";
import type { Stores } from "./stores.ts";

export function wirePublicIndex(
  { config, log, pool: requests, guard, identity }: Pick<Stores, "config" | "log" | "pool" | "guard" | "identity">,
  jobs: JobsWiring,
  /**
   * As in production unless given, as by a test that cannot wait that long: when it looks for what is due, and how long
   * after a pass over everyone the next may begin.
   */
  { looks = LOOKS, apartMs }: { readonly looks?: Looks; readonly apartMs?: number } = {},
) {
  const { TAP_URL, TAP_ADMIN_PASSWORD, PG_INDEXER_PASSWORD, INTERNAL_HOSTS: ownHosts } = config;
  const { publicRepos } = wirePublicRepos(guard, identity);
  const { doubt } = createPageChanges(requests);
  // Who is a member is not the indexer's to read.
  const standings = createStandings(requests);
  if (PG_INDEXER_PASSWORD === undefined) {
    wireIndexConfirmation({ log, due: createComparisonDue(requests), publicRepos, ownHosts, doubt, looks }, jobs);
    return undefined;
  }
  const connection = {
    ...connectionOf(config),
    username: config.PG_INDEXER_USER,
    password: PG_INDEXER_PASSWORD.reveal(),
  };
  // Of the role's sixteen connections each copy of the API takes two, and a third to read the channel.
  const poolOf = (max: number) =>
    createPool({ connection, service: "indexer", max, connectTimeoutS: config.PG_CONNECT_TIMEOUT_S, log });
  const pool = poolOf(2);
  const comparison = wireIndexComparison(
    {
      log,
      writer: createIndexWriter(pool),
      due: createComparisonDue(pool),
      passes: createComparisonPass(pool, apartMs),
      left: createLeftRepos(pool),
      isOurs: async (did) => (await standings([did])).get(did) !== "outsider",
      publicRepos,
      ownHosts,
      // Whether a member is signed in is not the indexer's to read.
      doubt,
      looks,
    },
    jobs,
  );
  // config.ts holds the address and the password together or neither.
  if (TAP_URL === undefined || TAP_ADMIN_PASSWORD === undefined)
    return { counts: () => Promise.resolve({}), stop: () => pool.close({ timeout: 0 }) };
  const lockPool = poolOf(1);
  const reader = createIndexReader({
    log,
    guard,
    pool,
    lockPool,
    url: new URL(TAP_URL),
    password: TAP_ADMIN_PASSWORD.reveal(),
    onReturn: () => void comparison.everyone(),
  });
  const stopping = new AbortController();
  const running = reader.run(stopping.signal);
  return {
    counts: reader.counts,
    /** Ends the reading once the event in hand is stored. Jobs still use the pool: stop them first. */
    async stop(): Promise<void> {
      stopping.abort();
      await running;
      await Promise.all([pool.close({ timeout: 0 }), lockPool.close({ timeout: 0 })]);
    },
  };
}
