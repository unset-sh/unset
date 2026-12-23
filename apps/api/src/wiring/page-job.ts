// The page job: finishes and repairs members' pages inside the API (modules/page/page-job.ts), over the same stores, page
// lock and picture checks as the requests. It is prompted when a request leaves something undone, and looks every few
// seconds for the pages that are due, which the indexer, an unfinished change or a process that died left in Postgres.
import { countProfileLevels, createProfileLevels, createStandings, ERASED } from "../libs/postgres/authorizer.ts";
import { createEligibility } from "../libs/postgres/eligibility.ts";
import { type PageChanges, STUCK_TRIES } from "../libs/postgres/page-changes.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { JOB_WAIT_MS } from "../libs/postgres/work-lease.ts";
import { type Did, parseDid, workingFor } from "../shared/identity/index.ts";
import { checkAccounts } from "../modules/account/account-checks.ts";
import { reportPageTry, syncPage, tryPage } from "../modules/page/page-job.ts";
import { type Logger, warnOf } from "../shared/log/index.ts";
import type { Images } from "./images.ts";
import type { JobsWiring } from "./jobs.ts";
import { type PageCards, wirePageCards, type wirePageLease } from "./page-cards.ts";
import { wirePublicRepos } from "./public-repos.ts";
import type { Stores } from "./stores.ts";

/** The runs that are not for one page. */
const DUE = "due";
const MEMBERS = "members";
const ACCOUNTS = "accounts";
const STATUSES = "statuses";
/** Pages asked for in one look; the rest are still the longest waiting at the next. */
const LOOK = 500;
/** One try at a page, its turn on the page included. */
const TRY_MS = 5 * 60_000;

type PageWorkDeps = {
  readonly log: Logger;
  readonly pool: Pool;
  readonly pageChanges: PageChanges;
  readonly pageLease: Pick<ReturnType<typeof wirePageLease>, "held" | "run">;
  readonly finishPage: PageCards["finishPage"];
  readonly confirmPage: PageCards["confirmPage"];
  readonly unpublished: Pick<PageCards["unpublished"], "forget">;
  /** Asks afresh where a member's repo is; throws when nobody can say. */
  readonly pdsOf: (did: Did) => Promise<URL>;
};

/** One try at a member's page, over the real stores. */
export function wirePageTry({
  log,
  pool,
  pageChanges,
  pageLease,
  finishPage,
  confirmPage,
  unpublished,
  pdsOf,
}: PageWorkDeps) {
  const eligibility = createEligibility(pool);
  const standings = createStandings(pool);
  const levels = createProfileLevels(pool);
  return tryPage({
    begin: pageChanges.begin,
    done: pageChanges.done,
    waits: pageChanges.waits,
    rarely: pageChanges.rarely,
    report: reportPageTry(log, STUCK_TRIES),
    sync: syncPage({
      // The index queues every page it sees change, and someone who never signed in here has no level to keep.
      whose: async (did) => {
        if ((await standings([did])).get(did) === "outsider") return "outsider";
        return (await levels.held(did))?.from === ERASED ? "erased" : "member";
      },
      finish: async (did) => {
        // Asked before their grant is used, as nobody may have looked at them for days: a grant for a server they have
        // left then ends (libs/atproto/oauth/oauth-client.ts), and no change counts as finished because it landed there.
        const found = await pdsOf(did).then(
          () => true,
          () => false,
        );
        if (!found) return "unread";
        const finished = (await eligibility(did)) === "signed_out" ? await confirmPage(did) : await finishPage(did);
        if (finished !== "unread") await pageChanges.read(did);
        return finished;
      },
      close: async (did) => {
        await levels.closeAsIndexed(did);
        return (await pageChanges.unread(did)) && (await levels.closeUnread(did));
      },
      forget: unpublished.forget,
      locked: (did, work, signal) =>
        pageLease.run(
          did,
          async () => {
            const value = await work();
            if (!pageLease.held()) throw new Error("page lease lost");
            return value;
          },
          async () => !signal.aborted && (await eligibility(did)) !== "gone",
        ),
      failed: () => log.warn("page.rehome_failed"),
    }),
  });
}

/**
 * Starts the job. `prompt` has a page looked at now; a queue that did not take it only leaves that to the next look.
 * `indexCompared`: this API compares the index with every PDS each day, so not every page is looked at daily.
 */
export function wirePageJob(
  { guard, identity, accountChecks, ...stores }: PageJobStores,
  images: Pick<Images, "libraryImages" | "privateImages">,
  jobs: JobsWiring,
  indexCompared = false,
) {
  const { log, pool } = stores;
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
  const page = wirePageTry({
    log,
    pool,
    pageChanges,
    pageLease: { held: pageLease.held, run: (did, work, goesOn) => levelTurns.run(did as Did, work, goesOn) },
    finishPage,
    confirmPage,
    unpublished,
    pdsOf: publicRepos.pdsOf,
  });

  // Neither of the next two fails its run: the next one is seconds away, and an outage of Postgres would otherwise be
  // counted as jobs that gave up long after it.
  const look = async (signal: AbortSignal) => {
    await narrowings.wake();
    await unpublished.wake();
    for (const did of await pageChanges.due(LOOK)) {
      if (signal.aborted) return;
      await started?.enqueue(did);
    }
  };
  /** Accounts whose time has come are asked about at their own PDS. */
  const askAccounts = async () => {
    const { count, failed } = await checkAccounts({
      ...accountChecks,
      ask: hostStatus,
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
    timeoutMs: TRY_MS,
    // One PDS that does not answer holds one of them up.
    concurrency: 2,
    sweeps: [
      { id: DUE, cron: "*/5 * * * * *" },
      { id: ACCOUNTS, cron: "*/10 * * * * *" },
      { id: STATUSES, cron: "15 * * * *" },
      { id: MEMBERS, cron: "30 3 * * *" },
    ],
    run: async (id, signal) => {
      signal.throwIfAborted();
      switch (id) {
        case DUE:
          return look(signal).catch(warnOf(log, "page.look_failed"));
        case ACCOUNTS:
          return askAccounts().catch(warnOf(log, "account.check_failed"));
        case STATUSES:
          return accountChecks.sweep().catch(warnOf(log, "account.check_failed"));
        case MEMBERS:
          await pageChanges.sweep(indexCompared);
          return reportLevels();
        default: {
          const did = parseDid(id);
          if (did !== null) await workingFor({ did, userId: await stores.memberUser(did) }, () => page(did, signal));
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
    /** The pages someone may have to look at (libs/postgres/page-changes.ts); undefined when Postgres does not say. */
    // ast-grep-ignore: no-silent-catch
    waiting: () => pageChanges.waiting().catch(() => undefined),
  };
}

type PageJobStores = Parameters<typeof wirePageLease>[0] &
  Pick<Stores, "pdsCall" | "guard" | "facts" | "accountChecks" | "memberUser"> & {
    readonly identity: Pick<Stores["identity"], "pdsOf">;
  };
export type PageJob = ReturnType<typeof wirePageJob>;
