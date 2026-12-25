// What the notification routes call (service.ts), and the store it keeps the inbox in, implemented by the postgres
// adapter. No Elysia here.
import type { Did } from "../../shared/identity/index.ts";
import type {
  Entry,
  Filter,
  ListedEntry,
  ListPosition,
  Notification,
  NotificationId,
  Reason,
  TakenBack,
} from "../../shared/notifications.ts";

/** The browser this inbox is read as. The user id and session id never leave the API. */
export type NotificationViewer = {
  readonly userId: string;
  readonly sessionId: string;
  /** When this browser's session began. An older-sessions-only row is visible only when it was sent after this. */
  readonly sessionCreatedAt: Date;
};

export type InboxViewer = NotificationViewer & { readonly did: Did };

export type InboxList = {
  /** Entries wait unlisted: the member's notification settings could not be read yet, so what they hide is not known. */
  readonly waiting: boolean;
  readonly entries: readonly Entry[];
  readonly count: number;
  /** The cursor of the next page; null when no older entries exist. */
  readonly next: string | null;
};

export type NotificationsPort = {
  /** `after` is the previous page's `next`, or absent for the newest page; `filter`, the only entries to list. */
  list(
    headers: Headers,
    limit: number,
    after?: string,
    filter?: Filter,
  ): Promise<{ ok: true; list: InboxList } | { ok: false; reason: "no_session" }>;
  markSeen(headers: Headers, upTo: string): Promise<{ ok: true } | { ok: false; reason: "no_session" | "invalid" }>;
  dismiss(headers: Headers, ids: readonly string[]): Promise<{ ok: true } | { ok: false; reason: "no_session" }>;
  dismissUpTo(headers: Headers, upTo: string): Promise<{ ok: true } | { ok: false; reason: "no_session" | "invalid" }>;
  /**
   * A completed sign-in, recorded for the member's other browsers and named by the browser it came from, coarsely
   * ("Firefox on macOS"), never its User-Agent or address. Failure is the caller's to log.
   */
  recordSignIn(viewer: InboxViewer, userAgent: string | undefined): Promise<void>;
};

/** What a plugin's notice may be sent under: the installation its run began with, still as it was then. */
export type NoticePermission = {
  readonly did: Did;
  readonly plugin: string;
  readonly operation: string;
  /** The installation's version (modules/plugins HeldInstallation). */
  readonly version: string;
};

/**
 * Every insert first asks whether the member hides the sender, in the transaction that writes: a hidden notice is not
 * stored, and takes no earlier one's place. An event (`sourceKey`) handled for the member before writes nothing. While their choices were never read it is stored, and waits unlisted.
 */
export type NotificationStore = {
  /** `sentAt` is the session's start for a sign-in alert, so the two times compare as the same instant. */
  insert(userId: string, notification: Notification, sentAt?: Date): Promise<void>;
  /**
   * What the member's choices list (modules/preferences/notification-settings): none of a sender they hide, and of any
   * but security none while their choices are not known. Dismissing and marking seen reach only what is listed.
   * Newest first, `limit` entries of those `filter` leaves; with `after`, only those sorting after that position.
   * `unseen` counts every counted entry the browser may see and has not seen, whichever of them this page lists.
   */
  list(
    viewer: NotificationViewer,
    limit: number,
    after?: ListPosition,
    filter?: Filter,
  ): Promise<{ readonly entries: ListedEntry[]; readonly unseen: number }>;
  /** Whether entries wait to be listed until the member's choices are known. */
  hasWaiting(viewer: NotificationViewer): Promise<boolean>;
  dismiss(viewer: NotificationViewer, ids: readonly NotificationId[]): Promise<Entry[]>;
  dismissUpTo(viewer: NotificationViewer, upTo: NotificationId): Promise<Entry[]>;
  markSeen(viewer: NotificationViewer, upTo: NotificationId): Promise<void>;
  /**
   * Inserts the notification unless the member was already sent `limit` like it in the last `hours`; true when
   * inserted. Alike: the same plugin, else the same reason and the member or community it is about, else the same reason and topic.
   * Concurrent inserts of like notifications are counted one after another. Nothing is inserted once one of `members`,
   * those it is for and about, was erased or that has begun.
   */
  insertUnder(
    userId: string,
    notification: Notification,
    limit: number,
    hours: number,
    members?: readonly Did[],
  ): Promise<boolean>;
  /**
   * Inserts a notice of how something stands, unless the newest of its reason, or of `ends`, about the same topic in the
   * last `hours` says so already (`there`). `refused` when it is not stored and none is there, which `insertUnder` does not
   * tell apart: the member is gone or going.
   */
  insertState(
    userId: string,
    notification: Notification,
    ends: Reason | undefined,
    hours: number,
  ): Promise<"stored" | "there" | "refused">;
  /**
   * A plugin's notice, inserted as `insert` does, or as `insertUnder` does with `under`, only while `permission` holds:
   * both are read and written in one transaction, so a removal of the plugin comes before the notice or after it.
   */
  insertPermitted(
    userId: string,
    notification: Notification,
    permission: NoticePermission,
    under?: { readonly limit: number; readonly hours: number },
  ): Promise<"inserted" | "hidden" | "handled" | "over_limit" | "denied">;
  /**
   * Deletes the member's entries with `reason` that are about `about`. One from before entries named their member is
   * matched by its topic, one of `topics`: a handle can have moved to someone else since, so it decides nothing more.
   * An event named in `what` is taken back whether it arrived yet or not. An entry that stands for another event too
   * stays, and so does one that names none and came after `until`, a moment by the caller's clock.
   */
  retract(userId: string, reason: Reason, about: Did, topics: readonly string[], what: TakenBack): Promise<void>;
  /** Deletes entries older than `keepDays` (the domain's KEEP_DAYS when omitted). */
  sweep(options?: { readonly signal?: AbortSignal; readonly keepDays?: number }): Promise<number>;
};
