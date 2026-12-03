// Words and times for one inbox entry. Times stay in UTC so the server and the browser draw the same text.
import type { NotificationEntry } from "#lib/server/accounts/index.ts";
import { reasonScreen } from "./reasons.ts";
import type { ReasonScreen } from "./reasons.ts";

export type NotificationView = Omit<ReasonScreen, "topicTitle"> & {
  readonly id: string;
  readonly sentAt: string;
  readonly seen: boolean;
};

const time = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" });

/** `sentAt` as UTC text. The datetime attribute keeps the instant. */
export const timeText = (sentAt: string): string => `${time.format(new Date(sentAt))} UTC`;

/** The badge text. 10 means at least 10, which the bell shows as 9+. */
export const badgeText = (count: number): string => (count >= 10 ? "9+" : String(count));

/** The screen for an entry this build knows. One it does not know is left out. */
export function viewOf(entry: NotificationEntry): NotificationView | undefined {
  const screen = reasonScreen(entry.reason);
  if (screen === undefined) return undefined;
  const { topicTitle, ...shown } = screen;
  // A topic is the API's own words (a sign-in's "Firefox on macOS"), never text a person typed.
  const title =
    topicTitle !== undefined && entry.topic !== null ? topicTitle.replace("{topic}", entry.topic) : shown.title;
  return { ...shown, title, id: entry.id, sentAt: entry.sentAt, seen: entry.seen };
}
