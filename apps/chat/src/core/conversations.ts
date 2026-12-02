// The chat page's own words for conversations. Screens see only these; matrix/conversations.ts turns the SDK's rooms
// and events into them. Chat is one-to-one and encrypted only (private chat design, fix 3): a room is a conversation
// here only when an invite is the one way in, at most two people are in it, and it is Megolm-encrypted. The server
// refuses every other room; the page does not trust that alone, since it encrypts to everyone in a room.

/** One conversation, by the id the adapter gave it. */
export type ConversationId = string & { readonly __brand: "ConversationId" };

export type Conversation = {
  readonly id: ConversationId;
  /** The other person's chat id: never shown, only looked up for a name (old ADR 0107). */
  readonly with: string;
  /** Someone asked to talk and this member has not answered yet (the invite is the request). */
  readonly request: boolean;
  readonly unread: number;
  readonly lastActiveAt: number;
  /** The last message's text, for the recent-chat menu; null for a request, which shows no text before it is answered. */
  readonly preview: string | null;
};

/** Where one of this member's messages stands; another person's message is always "sent". */
export type Delivery = "sending" | "sent" | "failed";

/** A line of the conversation: text, or a message this browser cannot read. Text is never markup. */
export type Message = {
  readonly id: string;
  readonly mine: boolean;
  readonly at: number;
  readonly delivery: Delivery;
} & ({ readonly kind: "text"; readonly text: string } | { readonly kind: "unreadable" });

/**
 * - request: this member is invited; accept or decline first, and no text shows before that;
 * - waiting: the other person has not accepted this member's request yet; nothing can be sent until both are in;
 * - they_left: the other person left, or declined;
 * - waiting_for_encryption: this browser's encryption is not on for the room yet;
 * - key_changed: the other person's security key (their cryptographic identity) changed since this member's browsers
 *   first saw it; nothing is sent until the member accepts the new one, since a server of ours could have reset it;
 * - on: the composer sends.
 */
export type Composer = "request" | "waiting" | "they_left" | "waiting_for_encryption" | "key_changed" | "on";

export function composerOf(facts: {
  readonly mine: "join" | "invite";
  readonly other: "join" | "invite" | "out";
  readonly encryptionOn: boolean;
  readonly keyChanged: boolean;
}): Composer {
  if (facts.mine === "invite") return "request";
  if (facts.other === "out") return "they_left";
  if (facts.other === "invite") return "waiting";
  if (facts.keyChanged) return "key_changed";
  return facts.encryptionOn ? "on" : "waiting_for_encryption";
}

/** One-to-one, invite-only and Megolm-encrypted; anything else is never listed, opened, accepted or sent in. */
export const availableOf = (facts: {
  readonly joinRule: unknown;
  readonly people: number;
  readonly algorithm: unknown;
}): boolean => facts.joinRule === "invite" && facts.people <= 2 && facts.algorithm === "m.megolm.v1.aes-sha2";

export type ConversationView = {
  readonly conversation: Conversation;
  /** Empty while the composer is a request: the invitee sees accept or decline before any text. */
  readonly messages: readonly Message[];
  readonly composer: Composer;
  readonly hasOlder: boolean;
};

/** What the screens can do with conversations; every call reports its outcome, nothing is thrown. */
export type Conversations = {
  /** Calls `onList` now and on every change, until the returned stop is called. */
  readonly watchList: (onList: (list: readonly Conversation[]) => void) => () => void;
  /** Calls `onView` now and on every change, marking the newest message read while the page is seen. */
  readonly watch: (id: ConversationId, onView: (view: ConversationView | null) => void) => () => void;
  /** The conversation already had with this person, or null; it makes nothing. */
  readonly find: (chatId: string) => Promise<ConversationId | null>;
  /** Sends a request: a new encrypted room with this person invited, and nothing else. Null when it failed. */
  readonly start: (chatId: string) => Promise<ConversationId | null>;
  readonly accept: (id: ConversationId) => Promise<boolean>;
  readonly decline: (id: ConversationId) => Promise<boolean>;
  /** Accepts the other person's changed security key (key_changed); only the member's own press calls it. */
  readonly acceptKey: (id: ConversationId) => Promise<boolean>;
  /**
   * Sends only while the composer is on. True once the message is in the conversation as "sending"; its delivery then
   * shows on the message. False when nothing was sent.
   */
  readonly send: (id: ConversationId, text: string) => Promise<boolean>;
  /** Sends a "failed" message of this member's again; false when there is no such message or it could not start. */
  readonly retry: (id: ConversationId, messageId: string) => Promise<boolean>;
  readonly older: (id: ConversationId) => Promise<void>;
};

/** The chat icon's number: conversations with new messages, and requests waiting for an answer. */
export const unreadChats = (list: readonly Conversation[]): number =>
  list.filter((c) => c.request || c.unread > 0).length;

const MINUTE = 60_000;
const startOfDay = (at: number) => new Date(at).setHours(0, 0, 0, 0);
/** Whole local days from `at` to `now`: 0 today, 1 yesterday. */
const daysAgo = (at: number, now: number) => Math.round((startOfDay(now) - startOfDay(at)) / (24 * 60 * MINUTE));

/** A row's time, as the recent-chat menu shows it: "now", "2m", "3h" today, "Yesterday", else a short date. */
export function ago(at: number, now: number, locale?: string): string {
  const minutes = Math.floor((now - at) / MINUTE);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const days = daysAgo(at, now);
  if (days === 0) return `${Math.floor(minutes / 60)}h`;
  if (days === 1) return "Yesterday";
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(at);
}

/** The divider above a day's messages: "Today", "Yesterday", else the date. */
export function dayLabel(at: number, now: number, locale?: string): string {
  const days = daysAgo(at, now);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(at);
}

/** Up to two initials of a display name, for the avatar. */
export const initials = (name: string): string =>
  name
    .split(/\s+/u)
    .filter((word) => word !== "")
    .slice(0, 2)
    .map((word) => [...word][0]?.toUpperCase() ?? "")
    .join("");
