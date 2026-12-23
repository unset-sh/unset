// One try at one member's page, the page job's work (wiring/page-job.ts): counted in Postgres before it starts, and the
// page leaves the queue only when nothing is left to do for it. What must happen and when the next try is stay in
// Postgres (libs/postgres/page-changes.ts), so losing the job queue or the process costs time and never the change.
import type { Did } from "../../shared/identity/index.ts";
import type { PageFinished } from "./finish-narrowings.ts";
import type { Logger } from "../../shared/log/index.ts";

/**
 * How one try at a page ended. `cards`: its level is right, and a card or a copy is not where it belongs.
 * `pictures`: all of that is right, and pictures no public card shows are still in the public repo.
 * `unread`: the page could not be read, so its level may be out of date; `closed`: nor for a day, and it is its owner's
 * alone from now on. `unsettled`: a store or the page's lock failed, so its level may be out of date.
 * `waits`: its level is right, and the rest needs the member to sign in again, or their account to be active again.
 */
export type PageSync = "done" | "cards" | "pictures" | "unread" | "closed" | "unsettled" | "waits";

export type PageTryPorts<Change> = {
  /** Counts the try and sets the time of the next one; null when the page is not due. */
  readonly begin: (did: Did) => Promise<(Change & { readonly tries: number; readonly owedSeconds?: number }) | null>;
  /** Takes the page off the queue, unless something asked for it since `begin`. */
  readonly done: (change: Change) => Promise<void>;
  /** Notes that the page needs only its member back, unless something asked for it since `begin`. */
  readonly waits: (change: Change) => Promise<void>;
  /** Puts the next try off, further each time, after a day of tries that left only pictures (loose-pictures.ts). */
  readonly rarely: (change: Change & { readonly tries: number }) => Promise<void>;
  /** Never throws. */
  readonly sync: (did: Did, signal: AbortSignal) => Promise<PageSync>;
  readonly report: (ended: PageSync, tries: number, owedSeconds?: number) => void;
};

export const tryPage =
  <Change>({ begin, done, waits, rarely, sync, report }: PageTryPorts<Change>) =>
  async (did: Did, signal: AbortSignal): Promise<void> => {
    signal.throwIfAborted();
    const change = await begin(did);
    if (change === null) return;
    const ended = await sync(did, signal);
    if (ended === "done") await done(change);
    if (ended === "waits") await waits(change);
    if (ended === "pictures") await rarely(change);
    report(ended, change.tries, change.owedSeconds);
  };

/**
 * By count of tries and how long the page has been owed its work, never whose page. From `stuckTries` on, someone has to look at it, unless it waits or has only
 * pictures left: those are logged on their own, and it is often nobody here who can do something about them.
 */
export const reportPageTry =
  (log: Logger, stuckTries: number) =>
  (ended: PageSync, tries: number, owedSeconds?: number): void => {
    if (ended === "done") return log.info("page.sync_done", { attempt: tries });
    if (ended === "waits") return log.info("page.sync_waits", { attempt: tries });
    const age = owedSeconds === undefined ? {} : { ms: owedSeconds * 1000 };
    log.warn("page.sync_failed", { reason: ended, attempt: tries, ...age });
    if (ended === "closed") log.error("page.closed_unread", { attempt: tries });
    if (tries >= stuckTries && ended !== "pictures") log.error("page.stuck", { reason: ended, attempt: tries });
  };

/**
 * One page's sync, all of it under the page's own lock: the page's unfinished changes are carried on, it is held to the
 * level its record has, its cards moved to match and what its audiences are owed published
 * (modules/page/finish-narrowings.ts). A page that cannot be read is held to what the index has of it when that is for
 * fewer people, and is closed once it stays unread for a day.
 */
export const syncPage =
  ({
    whose,
    finish,
    close,
    forget,
    locked,
    failed,
  }: {
    readonly whose: (did: Did) => Promise<"member" | "erased" | "outsider">;
    readonly finish: (did: Did) => Promise<PageFinished>;
    /** Holds the unread page to the index if that is for fewer people, and closes it after a day; whether it closed. */
    readonly close: (did: Did) => Promise<boolean>;
    /** Drops what is still owed to the audiences of someone who has no page here. */
    readonly forget: (did: Did) => Promise<void>;
    readonly locked: <T>(did: Did, work: () => Promise<T>, signal: AbortSignal) => Promise<T>;
    readonly failed: () => void;
  }) =>
  async (did: Did, signal: AbortSignal): Promise<PageSync> => {
    try {
      const work = async (): Promise<PageSync> => {
        // The lock can take longer to get than the process has left.
        signal.throwIfAborted();
        if ((await whose(did)) !== "member") {
          await forget(did);
          return "done";
        }
        const finished = await finish(did);
        if (finished !== "unread") return finished;
        return (await close(did)) ? "closed" : "unread";
      };
      return await locked(did, work, signal);
    } catch {
      failed();
      return "unsettled";
    }
  };
