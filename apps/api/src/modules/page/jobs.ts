// The page job's own rules: which pages a look takes, when they are all looked at, who has no page here and when one is
// closed; what a try does with these is in ./page-job.ts. The queue is the API's (wiring/page-job.ts).
import type { Standing } from "../../shared/authz/public-page.ts";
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

export type PageWorkDeps<Change> = {
  readonly log: Logger;
  /** The pages that are due (libs/postgres/page-changes.ts). */
  readonly pageChanges: Pick<PageTryPorts<Change>, "begin" | "done" | "waits" | "rarely"> & {
    readonly read: (did: Did) => Promise<void>;
    /** Notes that the page could not be read; whether it has not been for a day. */
    readonly unread: (did: Did) => Promise<boolean>;
  };
  /** Tries after which someone has to look at a page that is still due. */
  readonly stuckTries: number;
  /** Whether background work may be done for a member now: `gone` is erased or being erased. */
  readonly eligibility: (did: Did) => Promise<"gone" | "signed_out" | "signed_in">;
  readonly standingOf: (did: Did) => Promise<Standing | undefined>;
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
export function pageTry<Change>({
  log,
  pageChanges,
  stuckTries,
  eligibility,
  standingOf,
  levels,
  pageLease,
  finishPage,
  confirmPage,
  unpublished,
  pdsOf,
}: PageWorkDeps<Change>) {
  return tryPage({
    begin: pageChanges.begin,
    done: pageChanges.done,
    waits: pageChanges.waits,
    rarely: pageChanges.rarely,
    report: reportPageTry(log, stuckTries),
    sync: syncPage({
      // The index queues every page it sees change, and someone who never signed in here has no level to keep.
      whose: async (did) => {
        if ((await standingOf(did)) === "outsider") return "outsider";
        return (await levels.isErased(did)) ? "erased" : "member";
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

type PageJobDeps = {
  readonly log: Logger;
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
  /** One try at a member's page (`pageTry`). */
  readonly page: (did: Did, signal: AbortSignal) => Promise<void>;
  /** This API compares the index with every PDS each day, so not every page is looked at daily. */
  readonly indexCompared: boolean;
  /** Asks the queue for a try; undefined without one. */
  readonly enqueue: (did: Did) => Promise<void> | undefined;
};

/** The page's runs, and what the rest of the API asks of them. */
export function pageJob({
  log,
  pageChanges,
  narrowings,
  unpublished,
  memberUser,
  countLevels,
  page,
  indexCompared,
  enqueue,
}: PageJobDeps) {
  // Neither this nor the look at accounts fails its run: the next one is seconds away, and an outage of Postgres would
  // otherwise be counted as jobs that gave up long after it.
  const look = async (signal: AbortSignal) => {
    await narrowings.wake();
    await unpublished.wake();
    for (const did of await pageChanges.due(LOOK)) {
      if (signal.aborted) return;
      await enqueue(did);
    }
  };
  /** How far the levels Postgres decides from are from complete: read only, and never the reason a sweep fails. */
  const reportLevels = () =>
    countLevels().then(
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
          await pageChanges.sweep(indexCompared);
          return reportLevels();
        default: {
          const did = parseDid(id);
          if (did !== null) await workingFor({ did, userId: await memberUser(did) }, () => page(did, signal));
        }
      }
    },
    asked: {
      /** Has a page looked at now. A queue that did not take it only leaves that to the next look. */
      prompt: async (did: Did): Promise<void> => {
        // The next look finds it.
        // ast-grep-ignore: no-silent-catch
        await enqueue(did)?.catch(() => undefined);
      },
      /** The pages someone may have to look at (libs/postgres/page-changes.ts); undefined when Postgres does not say. */
      // ast-grep-ignore: no-silent-catch
      waiting: () => pageChanges.waiting().catch(() => undefined),
    },
  };
}
