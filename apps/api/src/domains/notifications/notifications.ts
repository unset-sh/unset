// The notification inbox (Undefined6799/unset@8139537 domains/notifications/notifications.ts; P2.27, ADR 0079 and
// 0081). A source sends with `notify`, and that is the only way in. The list, the badge and dismissing know nothing
// about any source. This port keeps the sign-in alert. The privacy-notice source stays in the old app until this
// app has that notice; devices and the sign-in history tab are not part of this inbox.
// The shape follows Bluesky's app.bsky.notification: a list per account, newest first, a reason per item, and no
// PDS record. The rows are private server state.

/** Every reason a notification may have. Closed: the table's CHECK holds the same list. */
export const REASONS = ["sign_in"] as const;
export type Reason = (typeof REASONS)[number];

declare const notificationIdBrand: unique symbol;
/** A notification's id, as the store made it: a UUID. */
export type NotificationId = string & { readonly [notificationIdBrand]: true };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A form's id, if it has a UUID's shape; anything else is null. */
export function parseNotificationId(raw: string | null): NotificationId | null {
  return raw !== null && UUID.test(raw) ? (raw as NotificationId) : null;
}

/**
 * The ids a "Dismiss selected" form sends: those with a UUID's shape, each once, at most DISMISS_MAX.
 * Anything else is dropped, so a form naming nothing valid dismisses nothing.
 */
export function parseNotificationIds(raw: readonly string[]): NotificationId[] {
  const ids = new Set<NotificationId>();
  for (const value of raw) {
    const id = parseNotificationId(value);
    if (id !== null) ids.add(id);
    if (ids.size === DISMISS_MAX) break;
  }
  return [...ids];
}

/** What a source sends. No text a person wrote: the screens draw the words from the reason. */
export type Notification = {
  readonly reason: Reason;
  /** What the reason is about, in the reason's own terms. 1 to 64 printable ASCII. */
  readonly topic?: string;
  /** Sending the same key again for the same member keeps one entry. 1 to 128 printable ASCII. */
  readonly dedupeKey?: string;
  /**
   * Only a browser signed in before the entry was sent may see or open it. A new sign-in uses this so the browser
   * that signed in cannot clear the alert from the member's other browsers.
   */
  readonly olderSessionsOnly?: boolean;
};

/** One entry as the store lists it: only those this browser may see. */
export type Entry = {
  readonly id: NotificationId;
  readonly reason: Reason;
  readonly topic: string | null;
  readonly sentAt: Date;
  /** This browser has shown it. The badge no longer counts it. It stays listed until it is dismissed. */
  readonly seen: boolean;
};

/** The bell's panel shows this many. */
export const BELL_LIMIT = 5;
/** The page shows this many. Dismiss all covers older ones too: it names a time, not a list. */
export const PAGE_LIMIT = 50;
/** One "Dismiss selected" names at most this many: everything the page lists. */
export const DISMISS_MAX = PAGE_LIMIT;
/** The badge counts this far, then reads "9+". */
export const COUNT_CAP = 10;
/** No entry outlives this, dismissed or not. The API's sweep deletes older rows. */
export const KEEP_DAYS = 30;

const KEY = /^[\x21-\x7e]+$/;
const fits = (value: string | undefined, max: number): boolean =>
  value === undefined || (value.length >= 1 && value.length <= max && KEY.test(value));

export type NotifyResult = { readonly ok: true } | { readonly ok: false; readonly error: "notification_invalid" };

/** Where a sent notification is stored. */
export type Outbox = { readonly insert: (notification: Notification) => Promise<void> };

/** The one way to send a notification. A reason outside the list or an over-long key is refused, never stored. */
export async function notify(outbox: Outbox, notification: Notification): Promise<NotifyResult> {
  if (!(REASONS as readonly string[]).includes(notification.reason)) {
    return { ok: false, error: "notification_invalid" };
  }
  if (!fits(notification.topic, 64) || !fits(notification.dedupeKey, 128)) {
    return { ok: false, error: "notification_invalid" };
  }
  await outbox.insert(notification);
  return { ok: true };
}

export type NotificationList = {
  /** Newest first. */
  readonly entries: readonly Entry[];
  /**
   * How many this browser has not seen yet, counted up to COUNT_CAP. A seen entry stays listed until it is
   * dismissed, and no longer counts.
   */
  readonly count: number;
  /** More exist than `entries` holds. */
  readonly more: boolean;
};

/** How many entries a read for a list of `limit` takes: enough to show it, count the badge and know of more. */
export const readSize = (limit: number): number => Math.max(limit, COUNT_CAP) + 1;

/** The bell's read size. */
export const BELL_READ = readSize(BELL_LIMIT);

/**
 * Up to `limit` entries and the badge's count, from a newest-first read of `readSize(limit)` entries. The unseen
 * entries are the newest, so the read counts them exactly up to the cap.
 */
export function listOf(read: readonly Entry[], limit: number): NotificationList {
  const unseen = read.filter((entry) => !entry.seen).length;
  return { entries: read.slice(0, limit), count: Math.min(unseen, COUNT_CAP), more: read.length > limit };
}
