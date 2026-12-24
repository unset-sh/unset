// Words and times for one inbox entry. Times stay in UTC so the server and the browser draw the same text.
import type { NotificationEntry } from "#lib/server/accounts/index.ts";
import { reasonScreen } from "./reasons.ts";
import type { ReasonScreen } from "./reasons.ts";

export type NotificationView = Omit<ReasonScreen, "topicTitle" | "topicBody" | "titles"> & {
  readonly id: string;
  readonly reason: string;
  /** What the entry is about, as the API wrote it: a handle or DID for a request, else a label. */
  readonly topic: string | null;
  /** The proven handle of whom `title` calls by a name they chose; it is shown wherever the title is. */
  readonly handle?: string;
  readonly sentAt: string;
  readonly seen: boolean;
  /** This browser asked for what it reports, so it cannot dismiss it. */
  readonly own?: true;
  /** A plugin's notice opens the plugin's page, at the place it named, in place of `href`. */
  readonly plugin?: { readonly name: string; readonly at?: string };
  /** The member the entry is about, by DID. */
  readonly member?: string;
  /** The community the entry is about, by DID, whose page it opens. */
  readonly community?: string;
};

const time = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" });

/** `sentAt` as UTC text. The datetime attribute keeps the instant. */
export const timeText = (sentAt: string): string => `${time.format(new Date(sentAt))} UTC`;

const day = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short" });

/** `sentAt` as a list's compact time, "12 min ago", relative to `now` (ms). Past a week, the UTC date. */
export function agoText(sentAt: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(sentAt)) / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days} days ago`;
  return day.format(new Date(sentAt));
}

const COMMUNITY_REASONS: ReadonlySet<string> = new Set(["community_join_request", "community_accepted"]);

export type Source = "people" | "communities" | "plugins" | "security";
const SECURITY_REASONS: ReadonlySet<string> = new Set([
  "sign_in",
  "chat_key_reset",
  "chat_history_deleted",
  "account_deletion_requested",
  "space_open",
  "space_closed",
  "space_limited",
  "security_changed",
]);
/** Where an entry comes from, for the page's source filters: a person, a community, a plugin, or the account's own safety. */
export const sourceOf = (view: Pick<NotificationView, "reason">): Source =>
  SECURITY_REASONS.has(view.reason)
    ? "security"
    : COMMUNITY_REASONS.has(view.reason)
      ? "communities"
      : view.reason === "plugin"
        ? "plugins"
        : "people";

/** The badge text. 10 means at least 10, which the bell shows as 9+. */
export const badgeText = (count: number): string => (count >= 10 ? "9+" : String(count));

/** The screen for an entry this build knows. One it does not know is left out. */
export function viewOf(entry: NotificationEntry): NotificationView | undefined {
  const screen = reasonScreen(entry.reason);
  if (screen === undefined) return undefined;
  const { topicTitle, topicBody, titles, ...shown } = screen;
  // A topic is the API's own words (a sign-in's "Firefox on macOS"), a plugin's title or a member's handle, never text a
  // person typed. A display name is, so it comes with the handle, and in isolates (U+2068, U+2069), which keep a name
  // written right to left from reordering the words around it: https://www.w3.org/International/questions/qa-bidi-unicode-controls
  const who = entry.name === undefined ? entry.topic : `\u2068${entry.name}\u2069`;
  const filled = (words: string, by: string) => words.replace("{topic}", () => by);
  const named =
    titles !== undefined && entry.topic !== null && Object.hasOwn(titles, entry.topic)
      ? (titles[entry.topic] ?? shown.title)
      : shown.title;
  const title = topicTitle !== undefined && who !== null ? filled(topicTitle, who) : named;
  // A plugin's notice says what the plugin wrote; shown as text, never markup.
  const body = entry.text ?? (topicBody !== undefined && who !== null ? filled(topicBody, who) : shown.body);
  const plugin =
    entry.plugin === null
      ? {}
      : { plugin: { name: entry.plugin, ...(entry.place === null ? {} : { at: entry.place }) }, action: "Open plugin" };
  return {
    ...shown,
    title,
    body,
    hint: entry.text ?? (entry.name === undefined ? shown.hint : `@${entry.topic} · ${shown.hint}`),
    id: entry.id,
    reason: entry.reason,
    topic: entry.topic,
    ...(entry.name === undefined || entry.topic === null ? {} : { handle: entry.topic }),
    sentAt: entry.sentAt,
    seen: entry.seen,
    ...(entry.own === undefined ? {} : { own: entry.own }),
    ...plugin,
    ...(entry.member === undefined ? {} : { member: entry.member }),
    ...(entry.community === undefined ? {} : { community: entry.community }),
  };
}

/**
 * Whether `entry` is the pointer to a friend request the member can answer in the requests list, which then shows it once.
 * Told by the writer's DID: a handle can be another's by the time the second list is read.
 */
export function pointsAtRequest(
  entry: Pick<NotificationView, "reason" | "member">,
  requests: readonly { readonly did: string }[],
): boolean {
  return entry.reason === "friend_request" && requests.some((request) => request.did === entry.member);
}
