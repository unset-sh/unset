// The inbox's store. The postgres adapter implements it. A domain file so the module names the port and the
// adapter depends inward.
import type { Entry, Notification, NotificationId, Reason } from "./notifications.ts";

/** The browser this inbox is read as. The user id and session id never leave the API. */
export type NotificationViewer = {
  readonly userId: string;
  readonly sessionId: string;
  /** When this browser's session began. An older-sessions-only row is visible only when it was sent after this. */
  readonly sessionCreatedAt: Date;
};

export type NotificationStore = {
  /** `sentAt` is the session's start for a sign-in alert, so the two times compare as the same instant. */
  insert(userId: string, notification: Notification, sentAt?: Date): Promise<void>;
  /** Newest first, `limit` entries; with `after`, only those sorting after that entry (none when it is gone). */
  list(viewer: NotificationViewer, limit: number, after?: NotificationId): Promise<Entry[]>;
  dismiss(viewer: NotificationViewer, ids: readonly NotificationId[]): Promise<Entry[]>;
  dismissUpTo(viewer: NotificationViewer, upTo: NotificationId): Promise<Entry[]>;
  markSeen(viewer: NotificationViewer, upTo: NotificationId): Promise<void>;
  /**
   * Inserts the notification unless the member was already sent `limit` with its reason and topic in the last `hours`;
   * true when inserted. Inserts at once for one member and topic are counted one after another, so none pass the limit.
   */
  insertUnder(userId: string, notification: Notification, limit: number, hours: number): Promise<boolean>;
  /** Deletes the member's entries with `reason` whose topic is one of `topics`. */
  retract(userId: string, reason: Reason, topics: readonly string[]): Promise<void>;
  /** Deletes entries older than `keepDays` (the domain's KEEP_DAYS when omitted). */
  sweep(options?: { readonly signal?: AbortSignal; readonly keepDays?: number }): Promise<number>;
};
