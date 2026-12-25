// The notification inbox: sources send with `notify`, and the list, badge and dismissal know nothing about any source.
// Rows are private server state with no PDS record; the shape follows Bluesky's app.bsky.notification.
import type { Did } from "./identity/index.ts";

/**
 * The reasons about another member (modules/graph): a pointer to the inbox, which holds the request itself. The topic
 * shows their handle then, or their DID (wiring/graph.ts `tell`), so their erasure takes these entries by it.
 */
export const GRAPH_REASONS = [
  "follow_request",
  "friend_request",
  "follow_accepted",
  "friend_accepted",
  // Retired (RETIRED_REASONS): older rows live out KEEP_DAYS unlisted.
  "follow_ended",
  "friend_ended",
  "follower_removed",
  // Follows need no answer.
  "new_follower",
] as const;

/** Every reason a notification may have. Closed: the table's CHECK holds the same list. */
export const REASONS = [
  "sign_in",
  ...GRAPH_REASONS,
  // Chat (modules/chat): the time is the topic.
  "chat_key_reset",
  "chat_history_deleted",
  // A plugin's notice (sh.unset.plugin.notify): the topic is the plugin's title.
  "plugin",
  "community_join_request",
  "community_accepted",
  // Someone asked to delete the account without a confirmation (libs/auth/deletion-requests.ts).
  "account_deletion_requested",
  // Others could read a space of the member's that only unset's rules should open (wiring/space-notices.ts); the topic
  // is what is in it.
  "space_open",
  "space_closed",
  // Another app keeps out of such a space people it is for.
  "space_limited",
  // A way to confirm was added, removed or replaced (libs/auth/factor-notices.ts): which one is the topic.
  "security_changed",
] as const;
export type Reason = (typeof REASONS)[number];

export const COMMUNITY_REASONS: readonly string[] = [
  "community_join_request",
  "community_accepted",
] satisfies readonly Reason[];
/** Whether an entry for `reason` is about a community rather than a member. */
export const isCommunityReason = (reason: string): boolean => COMMUNITY_REASONS.includes(reason);

/**
 * The account's own security: always listed and counted, whatever the member hides. Each session sees and
 * dismisses one for itself, so none clears it for the member's others.
 */
export const SECURITY_REASONS: readonly string[] = [
  "sign_in",
  "chat_key_reset",
  "chat_history_deleted",
  "account_deletion_requested",
  "space_open",
  "space_closed",
  "space_limited",
  "security_changed",
] satisfies readonly Reason[];

/** Reasons no longer sent and never listed: an unfollow, an unfriend or a removal changes the other side quietly. */
export const RETIRED_REASONS: readonly Reason[] = ["follow_ended", "friend_ended", "follower_removed"];

declare const notificationIdBrand: unique symbol;
/** A notification's id, as the store made it: a UUID. */
export type NotificationId = string & { readonly [notificationIdBrand]: true };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A form's id, if it has a UUID's shape; anything else is null. */
export function parseNotificationId(raw: string | null): NotificationId | null {
  return raw !== null && UUID.test(raw) ? (raw as NotificationId) : null;
}

/** The ids a "Dismiss selected" form sends: UUID-shaped, each once, at most PAGE_LIMIT; anything else is dropped. */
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
 * Which notices about someone to take back: every one, or what was sent up to `until`, when whoever takes it back asked
 * to. With `event`, the notice's `sourceKey`, that one goes whenever it arrives, and no other that has a key.
 */
export type TakenBack = "all" | { readonly event?: string | undefined; readonly until: string };

/** What a source sends. The screens draw the words from the reason; only a plugin's notice carries its own text. */
export type Notification = {
  readonly reason: Reason;
  /** What the reason is about in its own terms, such as a sign-in's browser. 1 to 64 printable ASCII. */
  readonly topic?: string;
  /** The other member a follow or friend entry is about: their erasure deletes it, whatever handle they had then. */
  readonly about?: Did;
  /** Sending the same key again for the same member keeps one entry. 1 to 128 printable ASCII. */
  readonly dedupeKey?: string;
  /**
   * The event itself: the same each time it is delivered, and no other event's, such as a record's address with the
   * attempt it names. The member is told of it once in KEEP_DAYS, whatever they did with the entry. Only a digest of
   * it is kept. 1 to 1024 printable ASCII, no spaces.
   */
  readonly sourceKey?: string;
  /**
   * Only a browser signed in before the entry was sent may see or open it, so the new sign-in cannot clear the alert
   * elsewhere.
   */
  readonly olderSessionsOnly?: boolean;
  /** The session whose action this reports: it does not see the entry for REQUESTER_HIDDEN_HOURS, and never dismisses it. */
  readonly requesterSessionId?: string;
  /** A plugin's notice only, and always there: one line of plain text, 1 to 1400 characters. */
  readonly text?: string;
  /**
   * A plugin's notice only: the plugin's name, whose page the entry opens. The plugin's notices are counted and
   * replaced by it, and a `dedupeKey` replaces the earlier entry rather than keep it.
   */
  readonly plugin?: string;
  /** With `plugin` only: a place in the plugin's page, which opens with it as its location hash. */
  readonly place?: string;
  /** The community a community's entry is about, which its page is opened by: a name can become another's. */
  readonly community?: Did;
};

export const REQUESTER_HIDDEN_HOURS = 24;

/** One entry as the store lists it: only those this browser may see. */
export type Entry = {
  readonly id: NotificationId;
  readonly reason: Reason;
  readonly topic: string | null;
  /** The member a follow or friend entry is about, whose handle now is its topic; null for every other entry. */
  readonly about: Did | null;
  /** That member's display name now, beside the handle that is the topic; absent when either cannot be read. */
  readonly name?: string;
  /** The community an entry is about, whose handle when it was sent is its topic; absent for any other, and for one sent before entries kept it. */
  readonly community?: Did;
  /** A plugin's notice's text; null for every other reason. */
  readonly text: string | null;
  /** The plugin whose page a plugin's notice opens, and the place in it; null for every other entry. */
  readonly plugin: string | null;
  readonly place: string | null;
  readonly sentAt: Date;
  /** This browser's own action sent it, so it cannot dismiss it. */
  readonly own: boolean;
  /** This browser has shown it. The badge no longer counts it. It stays listed until it is dismissed. */
  readonly seen: boolean;
};

/**
 * Where an entry stands in the list: its moment in microseconds and its id. It says so by itself, so it goes on naming
 * the place once the entry is dismissed.
 */
export type ListPosition = { readonly at: string; readonly id: NotificationId };
export type ListedEntry = Entry & { readonly position: ListPosition };

/** A position as `?cursor=` carries it. */
export const CURSOR = /^\d{1,17}_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const cursorOf = ({ at, id }: ListPosition): string => `${at}_${id}`;
export function parseCursor(raw: string): ListPosition | null {
  const [at = "", id = ""] = raw.split("_");
  return CURSOR.test(raw) ? { at, id: id as NotificationId } : null;
}

/** What a list can be narrowed to: what this browser has not seen, or one kind of sender. */
export const FILTERS = ["unread", "people", "communities", "plugins", "security"] as const;
export type Filter = (typeof FILTERS)[number];

/** The page shows this many. Dismiss all covers older ones too: it names a time, not a list. */
export const PAGE_LIMIT = 50;
/** One "Dismiss selected" names at most this many: everything the page lists. */
/** The badge counts this far, then reads "9+". */
export const COUNT_CAP = 10;
/** No entry outlives this, dismissed or not. The API's sweep deletes older rows. */
export const KEEP_DAYS = 30;

const KEY = /^[\x21-\x7e]+$/;
const PLUGIN_NAME = /^[a-z][a-z0-9-]{1,39}$/;
const PLACE = /^[A-Za-z0-9._~/?=&%-]+$/;
const TOPIC = /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/;
// eslint-disable-next-line no-control-regex -- the refused characters are the control characters
const PLAIN = /^[^\u0000-\u001f\u007f]+$/u;
const fits = (value: string | undefined, max: number, shape = KEY): boolean =>
  value === undefined || (value.length >= 1 && value.length <= max && shape.test(value));

export type NotifyResult = { readonly ok: true } | { readonly ok: false; readonly error: "notification_invalid" };

/** Whether the store gets it: a muted one for an event does too, which hides it and notes the event as told. */
export const isKept = (notification: Notification, wanted: boolean): boolean =>
  wanted || notification.sourceKey !== undefined;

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
  if (!fits(notification.sourceKey, 1024)) {
    return { ok: false, error: "notification_invalid" };
  }
  if (
    (notification.plugin !== undefined && (!plugin || !PLUGIN_NAME.test(notification.plugin))) ||
    (notification.place !== undefined && (notification.plugin === undefined || !fits(notification.place, 200, PLACE)))
  ) {
    return { ok: false, error: "notification_invalid" };
  }
  if (notification.requesterSessionId !== undefined && !UUID.test(notification.requesterSessionId)) {
    return { ok: false, error: "notification_invalid" };
  }
  await outbox.insert(notification);
  return { ok: true };
}

export type NotificationList<E extends Entry = Entry> = {
  /** Newest first. */
  readonly entries: readonly E[];
  /** How many counted entries this browser has not seen, up to COUNT_CAP. */
  readonly count: number;
  /** More exist than `entries` holds. */
  readonly more: boolean;
};

/** How many entries a read for a list of `limit` takes: one more, to know of more. */
export const readSize = (limit: number): number => limit + 1;

/** Up to `limit` entries from a newest-first read of `readSize(limit)`, and the store's unseen count, capped. */
export function listOf<E extends Entry>(
  read: { readonly entries: readonly E[]; readonly unseen: number },
  limit: number,
): NotificationList<E> {
  const { entries, unseen } = read;
  return { entries: entries.slice(0, limit), count: Math.min(unseen, COUNT_CAP), more: entries.length > limit };
}
