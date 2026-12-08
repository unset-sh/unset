// The notification inbox. A source sends with `notify`, and that is the only way in. The list, the badge and dismissing know nothing
// about any source. Its sources are the sign-in alert and follows and friendships; devices and the sign-in history
// tab are not part of this inbox.
// The shape follows Bluesky's app.bsky.notification: a list per account, newest first, a reason per item, and no
// PDS record. The rows are private server state.

/** Every reason a notification may have. Closed: the table's CHECK holds the same list. */
export const REASONS = [
  "sign_in",
  // Follows and friendships (domains/graph): a pointer to the inbox, which holds the request or notice itself.
  "follow_request",
  "friend_request",
  "follow_accepted",
  "friend_accepted",
  // No longer sent: an ending is never announced (Alex, 2026-12-08). Kept while older rows live out KEEP_DAYS.
  "follow_ended",
  "friend_ended",
  "follower_removed",
  // Someone followed the member: follows need no answer (Alex, 2026-12-03). Listed last so the table's order stays.
  "new_follower",
  // Chat (modules/chat): the member's chat key was reset, or the history its resets kept was deleted; the time is the topic.
  "chat_key_reset",
  "chat_history_deleted",
  // A plugin's notice (domains/plugins, sh.unset.plugin.notify): the topic is the plugin's title, the text its own.
  "plugin",
] as const;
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
 * The ids a "Dismiss selected" form sends: those with a UUID's shape, each once, at most PAGE_LIMIT.
 * Anything else is dropped, so a form naming nothing valid dismisses nothing.
 */
export function parseNotificationIds(raw: readonly string[]): NotificationId[] {
  const ids = new Set<NotificationId>();
  for (const value of raw) {
    const id = parseNotificationId(value);
    if (id !== null) ids.add(id);
    if (ids.size === PAGE_LIMIT) break;
  }
  return [...ids];
}

/**
 * What a source sends. No text a person wrote: the screens draw the words from the reason, except a plugin's notice,
 * whose text is the plugin's (Alex, 2026-12-08).
 */
export type Notification = {
  readonly reason: Reason;
  /** What the reason is about, in the reason's own terms: a sign-in's browser ("Firefox on macOS"). 1 to 64 printable ASCII, spaces inside. */
  readonly topic?: string;
  /** Sending the same key again for the same member keeps one entry. 1 to 128 printable ASCII. */
  readonly dedupeKey?: string;
  /**
   * Only a browser signed in before the entry was sent may see or open it. A new sign-in uses this so the browser
   * that signed in cannot clear the alert from the member's other browsers.
   */
  readonly olderSessionsOnly?: boolean;
  /**
   * The session whose action this reports. For REQUESTER_HIDDEN_HOURS it neither sees nor dismisses the entry, so a
   * stolen session cannot hide what it did from the member's other browsers.
   */
  readonly requesterSessionId?: string;
  /** A plugin's notice only, and always there: one line of plain text, 1 to 1400 characters. */
  readonly text?: string;
};

export const REQUESTER_HIDDEN_HOURS = 24;

/** One entry as the store lists it: only those this browser may see. */
export type Entry = {
  readonly id: NotificationId;
  readonly reason: Reason;
  readonly topic: string | null;
  /** A plugin's notice's text; null for every other reason. */
  readonly text: string | null;
  readonly sentAt: Date;
  /** This browser has shown it. The badge no longer counts it. It stays listed until it is dismissed. */
  readonly seen: boolean;
};

/** The page shows this many. Dismiss all covers older ones too: it names a time, not a list. */
export const PAGE_LIMIT = 50;
/** One "Dismiss selected" names at most this many: everything the page lists. */
/** The badge counts this far, then reads "9+". */
export const COUNT_CAP = 10;
/** No entry outlives this, dismissed or not. The API's sweep deletes older rows. */
export const KEEP_DAYS = 30;

const KEY = /^[\x21-\x7e]+$/;
const TOPIC = /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/;
// eslint-disable-next-line no-control-regex -- the refused characters are the control characters
const PLAIN = /^[^\u0000-\u001f\u007f]+$/u;
const fits = (value: string | undefined, max: number, shape = KEY): boolean =>
  value === undefined || (value.length >= 1 && value.length <= max && shape.test(value));

export type NotifyResult = { readonly ok: true } | { readonly ok: false; readonly error: "notification_invalid" };

/** Where a sent notification is stored. */
export type Outbox = { readonly insert: (notification: Notification) => Promise<void> };

/** The one way to send a notification. A reason outside the list or an over-long key is refused, never stored. */
export async function notify(outbox: Outbox, notification: Notification): Promise<NotifyResult> {
  if (!(REASONS as readonly string[]).includes(notification.reason)) {
    return { ok: false, error: "notification_invalid" };
  }
  const plugin = notification.reason === "plugin";
  if (plugin !== (notification.text !== undefined) || !fits(notification.text, 1400, PLAIN)) {
    return { ok: false, error: "notification_invalid" };
  }
  if (!fits(notification.topic, 64, plugin ? PLAIN : TOPIC) || !fits(notification.dedupeKey, 128)) {
    return { ok: false, error: "notification_invalid" };
  }
  if (notification.requesterSessionId !== undefined && !UUID.test(notification.requesterSessionId)) {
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

/**
 * Up to `limit` entries and the badge's count, from a newest-first read of `readSize(limit)` entries. The unseen
 * entries are the newest, so the read counts them exactly up to the cap.
 */
export function listOf(read: readonly Entry[], limit: number): NotificationList {
  const unseen = read.filter((entry) => !entry.seen).length;
  return { entries: read.slice(0, limit), count: Math.min(unseen, COUNT_CAP), more: read.length > limit };
}
