// Home's "Since your last visit": what is new, by where it came from, read from the shell's bell and chat count.
// With nothing new it says so, a natural place to stop rather than a feed to keep scrolling.
import { sourceOf, type Source } from "#lib/notifications/view.ts";

type Bell =
  | Readonly<{ state: "unavailable" }>
  | Readonly<{ state: "ready"; entries: readonly Readonly<{ reason: string; seen: boolean }>[]; count: number }>;

export type SinceLine = Readonly<{ key: Source | "messages"; count: number; text: string }>;
export type Since =
  Readonly<{ state: "caught-up" }> | Readonly<{ state: "news"; lines: readonly SinceLine[]; more: boolean }>;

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
  if (chatUnread !== null && chatUnread > 0) {
    lines.push({
      key: "messages",
      count: chatUnread,
      text: messages(hideCounts ? null : chatUnread),
    });
  }
  const more = bell.count > unseen.length;
  return lines.length === 0 && !more ? { state: "caught-up" } : { state: "news", lines, more };
}
