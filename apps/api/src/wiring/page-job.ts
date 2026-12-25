// The page job's stores and queue (modules/page/jobs.ts): the same stores, page lock and picture checks as the requests.
import { countProfileLevels, createProfileLevels, createStandings, ERASED } from "../libs/postgres/authorizer.ts";
import { createEligibility } from "../libs/postgres/eligibility.ts";
import { STUCK_TRIES } from "../libs/postgres/page-changes.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { JOB_WAIT_MS } from "../libs/postgres/work-lease.ts";
import { accountRuns } from "../modules/account/jobs.ts";
import { pageJob, TRY_MS } from "../modules/page/jobs.ts";
import type { Did } from "../shared/identity/index.ts";
import type { Images } from "./images.ts";
import type { JobsWiring } from "./jobs.ts";
import { wirePageCards, type wirePageLease } from "./page-cards.ts";
import type { wirePublicRepos } from "./public-repos.ts";
import type { Stores } from "./stores.ts";

/** What a try at a member's page asks of Postgres. */
export const pageTryStores = (pool: Pool) => {
  const levels = createProfileLevels(pool);
  return {
    stuckTries: STUCK_TRIES,
    eligibility: createEligibility(pool),
    standings: createStandings(pool),
    levels: { ...levels, isErased: async (did: Did) => (await levels.held(did))?.from === ERASED },
  };
};

/** Starts the job, whose queue the runs that ask about accounts share. */
export function wirePageJob(
  { accountChecks, hostStatus, ...stores }: PageJobStores,
  images: Pick<Images, "libraryImages" | "privateImages">,
  jobs: JobsWiring,
  indexCompared = false,
) {
  const { log, pool, memberUser, publicRepos } = stores;
  const { levelTurns, pageChanges, narrowings, unpublished, finishPage, confirmPage } = wirePageCards(
    // No member is at hand to sign in again, so what the public repo holds is read without their grant too.
    { ...stores, leaseTimes: { waitMs: JOB_WAIT_MS, totalMs: TRY_MS } },
    images,
  );
  const page = pageJob({
    ...pageTryStores(pool),
    log,
    memberUser,
    pageChanges,
    narrowings,
    unpublished,
    finishPage,
    confirmPage,
    indexCompared,
    countLevels: () => countProfileLevels(pool),
    pageLease: levelTurns,
    pdsOf: publicRepos.pdsOf,
    enqueue: async (did): Promise<void> => started?.enqueue(did),
  });
  const accounts = accountRuns({ log, ...accountChecks, ask: hostStatus });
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

type PageJobStores = Parameters<typeof wirePageLease>[0] &
  Pick<Stores, "pdsCall" | "facts" | "accountChecks" | "memberUser"> &
  ReturnType<typeof wirePublicRepos>;
export type PageJob = ReturnType<typeof wirePageJob>;
