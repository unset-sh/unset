// The page job: finishes and repairs members' pages inside the API (server/jobs/page-job.ts), over the same stores, page
// lock and picture checks as the requests. It is prompted when a request leaves something undone, and looks every few
// seconds for the pages that are due, which the indexer, an unfinished change or a process that died left in Postgres.
import { readHostStatus } from "../libs/atproto/pds/host-status.ts";
import { libraryFetch } from "../libs/egress/index.ts";
import { countProfileLevels, createProfileLevels, createStandings, ERASED } from "../libs/postgres/authorizer.ts";
import { type PageChanges, STUCK_TRIES } from "../libs/postgres/page-changes.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { type Did, parseDid } from "../domains/identity/index.ts";
import { checkAccounts } from "../server/jobs/account-checks.ts";
import { reportPageTry, syncPage, tryPage } from "../server/jobs/page-job.ts";
import { type Logger, warnOf } from "../shared/log/index.ts";
import type { AuthzWiring } from "./authz.ts";
import type { Images } from "./images.ts";
import type { JobsWiring } from "./jobs.ts";
import { type PageCards, wirePageCards } from "./page-cards.ts";
import type { Stores } from "./stores.ts";

/** The runs that are not for one page. */
const DUE = "due";
const MEMBERS = "members";
const ACCOUNTS = "accounts";
/** Pages asked for in one look; the rest are still the longest waiting at the next. */
const LOOK = 500;

type PageWorkDeps = {
  readonly log: Logger;
  readonly pool: Pool;
  readonly pageChanges: PageChanges;
  readonly pageLease: Pick<PageCards["pageLease"], "held" | "run">;
  readonly finishPage: PageCards["finishPage"];
  readonly unpublished: Pick<PageCards["unpublished"], "forget">;
  readonly repair: AuthzWiring["queued"]["repair"];
};

/** One try at a member's page, over the real stores. */
export function wirePageTry({ log, pool, pageChanges, pageLease, finishPage, unpublished, repair }: PageWorkDeps) {
  const standings = createStandings(pool);
  const levels = createProfileLevels(pool);
  return tryPage({
    begin: pageChanges.begin,
    done: pageChanges.done,
    report: reportPageTry(log, STUCK_TRIES),
    sync: syncPage({
      // The index queues every page it sees change, and someone who never signed in here has no level to keep.
      whose: async (did) => {
        if ((await standings([did])).get(did) === "outsider") return "outsider";
        return (await levels.held(did))?.from === ERASED ? "erased" : "member";
      },
      repair,
      finish: async (did) => {
        const finished = await finishPage(did);
        if (finished !== "unread") await pageChanges.read(did);
        return finished;
      },
      close: async (did) => (await pageChanges.unread(did)) && (await levels.closeUnread(did)),
      forget: unpublished.forget,
      locked: (did, work) =>
        pageLease.run(did, async () => {
          const value = await work();
          if (!pageLease.held()) throw new Error("page lock lost");
          return value;
        }),
      failed: () => log.warn("page.rehome_failed"),
    }),
  });
}

/** Starts the job. `prompt` has a page looked at now; a queue that did not take it only leaves that to the next look. */
export function wirePageJob(
  { log, pool, pageJobLockPool, pdsCall, guard, plcUrl, resolveDid, queued, accountChecks }: PageJobStores,
  images: Pick<Images, "libraryImages" | "privateImages">,
  jobs: JobsWiring,
) {
  // No member is at hand to sign in again, so what the public repo holds is read without their grant too.
  const publicRepos = {
    fetch: libraryFetch(guard, plcUrl),
    pdsOf: async (did: Did) => (await resolveDid(did, { consistency: "fresh" })).pds,
  };
  const { pageLease, pageChanges, narrowings, unpublished, finishPage } = wirePageCards(
    { log, pool, pageLockPool: pageJobLockPool, pdsCall, facts: queued.facts, publicRepos },
    images,
  );
  const page = wirePageTry({ log, pool, pageChanges, pageLease, finishPage, unpublished, repair: queued.repair });

  // Neither of the next two fails its run: the next one is seconds away, and an outage of Postgres would otherwise be
  // counted as jobs that gave up long after it.
  const look = async () => {
    await narrowings.wake();
    await unpublished.wake();
    for (const did of await pageChanges.due(LOOK)) await started?.enqueue(did);
  };
  /** Accounts reported active again are asked about at their own PDS. */
  const askAccounts = async () => {
    const { count, failed } = await checkAccounts({
      ...accountChecks,
      ask: async (did) => {
        const pds = await publicRepos.pdsOf(did);
        return pds === null ? undefined : readHostStatus(publicRepos.fetch, pds, did);
      },
    });
    if (count > 0) log.info("account.checked", { count });
    if (failed > 0) log.warn("account.check_failed", { count: failed });
  };
  /** How far the levels Postgres decides from are from complete: read only, and never the reason a sweep fails. */
  const reportLevels = () =>
    countProfileLevels(pool).then(
      (counts) => {
        for (const [kind, count] of Object.entries(counts)) log.info("authz.levels", { kind, count });
      },
      () => log.warn("authz.levels_uncounted"),
    );

  const started = jobs?.start({
    name: "page",
    timeoutMs: 5 * 60_000,
    // One PDS that does not answer holds one of them up.
    concurrency: 2,
    sweeps: [
      { id: DUE, cron: "*/5 * * * * *" },
      { id: ACCOUNTS, cron: "*/10 * * * * *" },
      { id: MEMBERS, cron: "30 3 * * *" },
    ],
    run: async (id, signal) => {
      switch (id) {
        case DUE:
          return look().catch(warnOf(log, "page.look_failed"));
        case ACCOUNTS:
          return askAccounts().catch(warnOf(log, "account.check_failed"));
        case MEMBERS:
          await pageChanges.sweep();
          return reportLevels();
        default: {
          const did = parseDid(id);
          if (did !== null) await page(did, signal);
        }
      }
    },
  });
  return {
    prompt: async (did: Did): Promise<void> => {
      // The next look finds it.
      // ast-grep-ignore: no-silent-catch
      await started?.enqueue(did).catch(() => undefined);
    },
    /** Pages still queued after so many tries that someone has to look; undefined when Postgres does not say. */
    stuck: () => pageChanges.stuck().catch(() => undefined),
  };
}

type PageJobStores = Pick<
  Stores,
  "log" | "pool" | "pageJobLockPool" | "pdsCall" | "guard" | "plcUrl" | "resolveDid" | "queued" | "accountChecks"
>;
export type PageJob = ReturnType<typeof wirePageJob>;
