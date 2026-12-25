// The page job: finishes and repairs members' pages (./page-job.ts). It is prompted when a request leaves something
// undone, and looks every few seconds for the pages that are due, which the indexer, an unfinished change or a process
// that died left in Postgres. The queue is the API's (wiring/page-job.ts).
import type { EligibilityOf } from "../../shared/authz/index.ts";
import type { StandingsOf } from "../../shared/authz/public-page.ts";
import { type Did, parseDid, workingFor } from "../../shared/identity/index.ts";
import { type Logger, warnOf } from "../../shared/log/index.ts";
import type { PageFinished } from "./finish-narrowings.ts";
import { type PageTryPorts, reportPageTry, syncPage, tryPage } from "./page-job.ts";

/** The runs that are not for one page. */
const DUE = "due";
const MEMBERS = "members";
/** Pages asked for in one look; the rest are still the longest waiting at the next. */
const LOOK = 500;
/** One try at a page, its turn on the page included. */
export const TRY_MS = 5 * 60_000;

type PageTryDeps<Change> = {
  readonly log: Logger;
  /** The pages that are due (libs/postgres/page-changes.ts). */
  readonly pageChanges: Pick<PageTryPorts<Change>, "begin" | "done" | "waits" | "rarely"> & {
    readonly read: (did: Did) => Promise<void>;
    /** Notes that the page could not be read; whether it has not been for a day. */
    readonly unread: (did: Did) => Promise<boolean>;
  };
  /** Tries after which someone has to look at a page that is still due. */
  readonly stuckTries: number;
  readonly eligibility: EligibilityOf;
  readonly standings: StandingsOf;
  readonly levels: {
    readonly isErased: (did: Did) => Promise<boolean>;
    readonly closeAsIndexed: (did: Did) => Promise<void>;
    /** Closes a page nobody read for a day to everyone but its owner; whether it did. */
    readonly closeUnread: (did: Did) => Promise<boolean>;
  };
  readonly pageLease: {
    readonly held: () => boolean;
    readonly run: <T>(did: Did, work: () => Promise<T>, goesOn: () => Promise<boolean>) => Promise<T>;
  };
  readonly finishPage: (did: Did) => Promise<PageFinished>;
  readonly confirmPage: (did: Did) => Promise<PageFinished>;
  readonly unpublished: { readonly forget: (did: Did) => Promise<void> };
  /** Asks afresh where a member's repo is; throws when nobody can say. */
  readonly pdsOf: (did: Did) => Promise<URL>;
};

/** One try at a member's page. */
export function pageTry<Change>(deps: PageTryDeps<Change>) {
  const { log, pageChanges, eligibility, levels, pageLease } = deps;
  return tryPage({
    ...pageChanges,
    report: reportPageTry(log, deps.stuckTries),
    sync: syncPage({
      // The index queues every page it sees change, and someone who never signed in here has no level to keep.
      whose: async (did) => {
        if ((await deps.standings([did])).get(did) === "outsider") return "outsider";
        return (await levels.isErased(did)) ? "erased" : "member";
      },
      finish: async (did) => {
        // Asked before their grant is used, as nobody may have looked at them for days: a grant for a server they have
        // left then ends (libs/atproto/oauth/oauth-client.ts), and no change counts as finished because it landed there.
        const found = await deps.pdsOf(did).then(
          () => true,
          () => false,
        );
        if (!found) return "unread";
        const finished =
          (await eligibility(did)) === "signed_out" ? await deps.confirmPage(did) : await deps.finishPage(did);
        if (finished !== "unread") await pageChanges.read(did);
        return finished;
      },
      close: async (did) => {
        await levels.closeAsIndexed(did);
        return (await pageChanges.unread(did)) && (await levels.closeUnread(did));
      },
      forget: deps.unpublished.forget,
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

type PageJobDeps<Change> = PageTryDeps<Change> & {
  readonly pageChanges: {
    readonly due: (limit: number) => Promise<readonly Did[]>;
    readonly sweep: (indexCompared: boolean) => Promise<void>;
    readonly waiting: () => Promise<{ readonly stuck: number; readonly oldestS: number }>;
  };
  /** Each has the pages looked at that something unfinished waits for. */
  readonly narrowings: { readonly wake: () => Promise<void> };
  readonly unpublished: { readonly wake: () => Promise<void> };
  readonly memberUser: (did: Did) => Promise<string | null>;
  readonly countLevels: () => Promise<Readonly<Record<string, number>>>;
  /** This API compares the index with every PDS each day, so not every page is looked at daily. */
  readonly indexCompared: boolean;
  /** Asks the queue for a try. */
  readonly enqueue: (did: Did) => Promise<void>;
};

/** The page's runs, and what the rest of the API asks of them. */
export function pageJob<Change>(deps: PageJobDeps<Change>) {
  const { log, pageChanges, enqueue } = deps;
  const page = pageTry(deps);
  // Neither this nor the look at accounts fails its run: the next one is seconds away, and an outage of Postgres would
  // otherwise be counted as jobs that gave up long after it.
  const look = async (signal: AbortSignal) => {
    await deps.narrowings.wake();
    await deps.unpublished.wake();
    for (const did of await pageChanges.due(LOOK)) {
      if (signal.aborted) return;
      await enqueue(did);
    }
  };
  /** How far the levels Postgres decides from are from complete: read only, and never the reason a sweep fails. */
  const reportLevels = () =>
    deps.countLevels().then(
      (counts) => {
        for (const [kind, count] of Object.entries(counts)) log.info("authz.levels", { kind, count });
      },
      () => log.warn("authz.levels_uncounted"),
    );
  return {
    sweeps: {
      due: { id: DUE, cron: "*/5 * * * * *" },
      members: { id: MEMBERS, cron: "30 3 * * *" },
    },
    run: async (id: string, signal: AbortSignal): Promise<void> => {
      switch (id) {
        case DUE:
          return look(signal).catch(warnOf(log, "page.look_failed"));
        case MEMBERS:
          await pageChanges.sweep(deps.indexCompared);
          return reportLevels();
        default: {
          const did = parseDid(id);
          if (did !== null) await workingFor({ did, userId: await deps.memberUser(did) }, () => page(did, signal));
        }
      }
    },
    asked: {
      /** Has a page looked at now. A queue that did not take it only leaves that to the next look. */
      prompt: async (did: Did): Promise<void> => {
        // The next look finds it.
        // ast-grep-ignore: no-silent-catch
        await enqueue(did).catch(() => undefined);
      },
      /** The pages someone may have to look at (libs/postgres/page-changes.ts); undefined when Postgres does not say. */
      // ast-grep-ignore: no-silent-catch
      waiting: () => pageChanges.waiting().catch(() => undefined),
    },
  };
}
