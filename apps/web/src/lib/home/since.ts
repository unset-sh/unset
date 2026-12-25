// Home's summary: what is unread among the bell's few newest notifications, by where it came from, and in the chat.
// Older ones may be unread too, so it speaks of the recent ones only.
import { sourceOf, type Source } from "#lib/notifications/view.ts";

type Bell =
  | Readonly<{ state: "unavailable" }>
  | Readonly<{
      state: "ready";
      entries: readonly Readonly<{ reason: string; seen: boolean }>[];
      heldBack: boolean;
    }>;

export type SinceLine = Readonly<{ key: Source | "messages"; count: number; text: string }>;
/** No lines: none of the recent notifications is unread. */
export type Since = Readonly<{ title: string; lines: readonly SinceLine[] }>;

const ORDER: readonly Source[] = ["people", "communities", "plugins", "security"];
const TEXT: Record<Source, (count: number | null) => string> = {
  people: (count) => (count === null ? "New from people" : `${count} new from people`),
  communities: (count) => (count === null ? "From your communities" : `${count} from your communities`),
  plugins: (count) => (count === null ? "From your plugins" : `${count} from your plugins`),
  security: (count) => (count === null ? "About your account" : `${count} about your account`),
};
const messages = (count: number | null) =>
  count === null ? "Unread messages" : `${count} unread message${count === 1 ? "" : "s"}`;

/** With `hideCounts` (Settings › Accessibility) the lines name where news is without saying how much. */
export function since(bell: Bell | null, chatUnread: number | null, hideCounts = false): Since | null {
  if (bell?.state !== "ready") return null;
  const unseen = bell.entries.filter((entry) => !entry.seen);
  const lines: SinceLine[] = ORDER.flatMap((key) => {
    const count = unseen.filter((entry) => sourceOf(entry) === key).length;
    return count === 0 ? [] : [{ key, count, text: TEXT[key](hideCounts ? null : count) }];
  });
  const fromNotifications = lines.length > 0;
  const fromChat = chatUnread !== null && chatUnread > 0;
  if (fromChat) {
    lines.push({
      key: "messages",
      count: chatUnread,
      text: messages(hideCounts ? null : chatUnread),
    });
  }
  // Those held back may be unread.
  if (lines.length === 0) return bell.heldBack ? null : { title: "Recent notifications", lines };
  if (!fromNotifications) return { title: "Unread messages", lines };
  return { title: `Recent unread notifications${fromChat ? " and messages" : ""}`, lines };
}
