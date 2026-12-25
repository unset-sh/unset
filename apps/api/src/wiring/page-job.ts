// The page job: finishes and repairs members' pages inside the API (modules/page/jobs.ts), over the same stores, page
// lock and picture checks as the requests. It is prompted when a request leaves something undone, and looks every few
// seconds for the pages that are due, which the indexer, an unfinished change or a process that died left in Postgres.
import { countProfileLevels, createProfileLevels, createStandings, ERASED } from "../libs/postgres/authorizer.ts";
import { createEligibility } from "../libs/postgres/eligibility.ts";
import { type PageChange, STUCK_TRIES } from "../libs/postgres/page-changes.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { JOB_WAIT_MS } from "../libs/postgres/work-lease.ts";
import { accountRuns } from "../modules/account/jobs.ts";
import { pageJob, pageTry, type PageWorkDeps, TRY_MS } from "../modules/page/jobs.ts";
import type { Images } from "./images.ts";
import type { JobsWiring } from "./jobs.ts";
import { wirePageCards, type wirePageLease } from "./page-cards.ts";
import { wirePublicRepos } from "./public-repos.ts";
import type { Stores } from "./stores.ts";

/** One try at a member's page, over the real stores. */
export function wirePageTry({ pool, ...work }: PageTryStores) {
  const standings = createStandings(pool);
  const levels = createProfileLevels(pool);
  return pageTry({
    ...work,
    stuckTries: STUCK_TRIES,
    eligibility: createEligibility(pool),
    standingOf: async (did) => (await standings([did])).get(did),
    levels: { ...levels, isErased: async (did) => (await levels.held(did))?.from === ERASED },
  });
}

/** Starts the job. `indexCompared`: this API compares the index with every PDS each day. */
export function wirePageJob(
  { guard, identity, accountChecks, ...stores }: PageJobStores,
  images: Pick<Images, "libraryImages" | "privateImages">,
  jobs: JobsWiring,
  indexCompared = false,
) {
  const { log, pool, memberUser } = stores;
  // No member is at hand to sign in again, so what the public repo holds is read without their grant too.
  const { publicRepos, hostStatus } = wirePublicRepos(guard, identity);
  const { pageLease, levelTurns, pageChanges, narrowings, unpublished, finishPage, confirmPage } = wirePageCards(
    {
      ...stores,
      publicRepos,
      leaseTimes: { waitMs: JOB_WAIT_MS, totalMs: TRY_MS },
    },
    images,
  );
  const page = pageJob({
    log,
    pageChanges,
    narrowings,
    unpublished,
    memberUser,
    countLevels: () => countProfileLevels(pool),
    page: wirePageTry({
      log,
      pool,
      pageChanges,
      pageLease: { held: pageLease.held, run: (did, work, goesOn) => levelTurns.run(did, work, goesOn) },
      finishPage,
      confirmPage,
      unpublished,
      pdsOf: publicRepos.pdsOf,
    }),
    indexCompared,
    enqueue: (did): Promise<void> | undefined => started?.enqueue(did),
  });
  const accounts = accountRuns({ log, ...accountChecks, ask: hostStatus });
  // One queue for both features' runs.
  const started = jobs?.start({
    name: "page",
    timeoutMs: TRY_MS,
    // One PDS that does not answer holds one of them up.
    concurrency: 2,
    sweeps: [page.sweeps.due, ...accounts.sweeps, page.sweeps.members],
    run: async (id, signal) => {
      signal.throwIfAborted();
      await (accounts.run(id) ?? page.run(id, signal));
    },
  });
  return page.asked;
}

type PageTryStores = Omit<PageWorkDeps<PageChange>, "stuckTries" | "eligibility" | "standingOf" | "levels"> & {
  readonly pool: Pool;
};
type PageJobStores = Parameters<typeof wirePageLease>[0] &
  Pick<Stores, "pdsCall" | "guard" | "facts" | "accountChecks" | "memberUser"> & {
    readonly identity: Pick<Stores["identity"], "pdsOf">;
  };
export type PageJob = ReturnType<typeof wirePageJob>;
