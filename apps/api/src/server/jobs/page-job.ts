// One try at one member's page, the page job's work (wiring/page-job.ts): counted in Postgres before it starts, and the
// page leaves the queue only when nothing is left to do for it. What must happen and when the next try is stay in
// Postgres (libs/postgres/page-changes.ts), so losing the job queue or the process costs time and never the change.
import type { Did } from "../../domains/identity/index.ts";
import type { PageFinished } from "../../domains/page/finish-narrowings.ts";
import type { Logger } from "../../shared/log/index.ts";

/**
 * How one try at a page ended. `cards`: its level is right in both stores, and a card or a copy is not where it belongs.
 * `unread`: the page could not be read, so its level may be out of date; `closed`: nor for a day, and it is its owner's
 * alone from now on. `unsettled`: a store or the page's lock failed, so OpenFGA may hold another level than Postgres.
 * `waits`: its level is right, and the rest needs the member to sign in again.
 */
export type PageSync = "done" | "cards" | "unread" | "closed" | "unsettled" | "waits";

export type PageTryPorts<Change> = {
  /** Counts the try and sets the time of the next one; null when the page is not due. */
  readonly begin: (did: Did) => Promise<(Change & { readonly tries: number }) | null>;
  /** Takes the page off the queue, unless something asked for it since `begin`. */
  readonly done: (change: Change) => Promise<void>;
  /** Notes that the page needs only its member's sign-in, unless something asked for it since `begin`. */
  readonly waits: (change: Change) => Promise<void>;
  /** Never throws. */
  readonly sync: (did: Did, signal: AbortSignal) => Promise<PageSync>;
  readonly report: (ended: PageSync, tries: number) => void;
};

export const tryPage =
  <Change>({ begin, done, waits, sync, report }: PageTryPorts<Change>) =>
  async (did: Did, signal: AbortSignal): Promise<void> => {
    signal.throwIfAborted();
    const change = await begin(did);
    if (change === null) return;
    const ended = await sync(did, signal);
    if (ended === "done") await done(change);
    if (ended === "waits") await waits(change);
    report(ended, change.tries);
  };

/** By count of tries only, never whose page. From `stuckTries` on, someone has to look at it, unless it waits. */
export const reportPageTry =
  (log: Logger, stuckTries: number) =>
  (ended: PageSync, tries: number): void => {
    if (ended === "done") return log.info("page.sync_done", { attempt: tries });
    if (ended === "waits") return log.info("page.sync_waits", { attempt: tries });
    log.warn("page.sync_failed", { reason: ended, attempt: tries });
    if (ended === "closed") log.error("page.closed_unread", { attempt: tries });
    if (tries >= stuckTries) log.error("page.stuck", { reason: ended, attempt: tries });
  };

/**
 * One page's sync, all of it under the page's own lock: OpenFGA is brought to the level Postgres holds, which needs
 * nothing from the member's PDS, then the page's unfinished changes are carried on, both stores brought to the level its
 * record holds, its cards moved to match and what its audiences are owed published (domains/page/finish-narrowings.ts).
 * A page that stays unread for a day is closed: its level is a day old, and the index the page is shown from is no
 * better, since both missed the same change. Postgres closes it whether OpenFGA answers or not.
 */
export const syncPage =
  ({
    whose,
    repair,
    finish,
    close,
    forget,
    locked,
    failed,
  }: {
    readonly whose: (did: Did) => Promise<"member" | "erased" | "outsider">;
    readonly repair: (did: Did) => Promise<void>;
    readonly finish: (did: Did) => Promise<PageFinished | "waits">;
    /** Closes the page once it has gone unread for a day; whether it did. */
    readonly close: (did: Did) => Promise<boolean>;
    /** Drops what is still owed to the audiences of someone who has no page here. */
    readonly forget: (did: Did) => Promise<void>;
    readonly locked: <T>(did: Did, work: () => Promise<T>, signal: AbortSignal) => Promise<T>;
    readonly failed: () => void;
  }) =>
  async (did: Did, signal: AbortSignal): Promise<PageSync> => {
    const repaired = () =>
      repair(did).then(
        () => true,
        () => {
          failed();
          return false;
        },
      );
    try {
      const work = async (): Promise<PageSync> => {
        // The lock can take longer to get than the process has left.
        signal.throwIfAborted();
        const owner = await whose(did);
        if (owner !== "member") await forget(did);
        if (owner === "outsider") return "done";
        const settled = await repaired();
        if (owner === "erased") return settled ? "done" : "unsettled";
        const finished = await finish(did);
        if (finished !== "unread") return finished;
        if (!(await close(did))) return settled ? "unread" : "unsettled";
        await repaired();
        return "closed";
      };
      return await locked(did, work, signal);
    } catch {
      failed();
      return "unsettled";
    }
  };
