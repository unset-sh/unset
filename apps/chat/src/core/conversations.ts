// The chat page's own words for conversations; matrix/conversations.ts turns the SDK's rooms and events into them. A room
// is a conversation here only when an invite is the one way in, at most two people are in it, and it is Megolm-encrypted.
// The server refuses every other room, and the page checks too, since it encrypts to everyone in a room.

/**
 * A chat partner as the page shows them: their public name, the handle under it (unique, so it tells two people with
 * one name apart, and whether the account is one of unset's own.
 */
export type Partner = {
  readonly name: string;
  readonly handle?: string;
  readonly official: boolean;
  /** Still under unset.sh's new-member limits: shown as a "New member" tag. */
  readonly newMember?: boolean;
  /**
   * When they reset their chat key in the last 30 days, having lost their passkey and recovery key (ms since the
   * epoch): it may not be them, so the page says so until the member has reviewed it.
   */
  readonly keyResetAt?: number;
};

/** One conversation, by the id the adapter gave it. */
export type ConversationId = string & { readonly __brand: "ConversationId" };

export type Conversation = {
  readonly id: ConversationId;
  /** The other person's chat id: never shown, only looked up for a name. */
  readonly with: string;
  /** Someone asked to talk and this member has not answered yet (the invite is the request). */
  readonly request: boolean;
  readonly unread: number;
  readonly lastActiveAt: number;
  /** The last message's text, for the recent-chat menu; null for a request, which shows no text before it is answered. */
  readonly preview: string | null;
  /** This member compared security codes with the other person and they matched, for the identity they have now. */
  readonly verified: boolean;
};

/** The most UTF-16 units a request's intro holds; the server caps its ciphertext to match (apps/chat-server-policy). */
export const INTRO_MAX = 500;

/**
 * A stranger's intro as the request shows it: no format or control characters (bidi overrides, zero-width), each run
 * of spaces one space and of line breaks one break, cut to INTRO_MAX, so it cannot fake or push away the screen
 * around it. The server caps only its ciphertext, which holds more.
 */
export const shownIntro = (text: string): string =>
  text
    .replace(/\r\n?/gu, "\n")
    .replace(/[\p{Cf}]|(?![\t\n])\p{Cc}/gu, "")
    .replace(/[^\S\n]+/gu, " ")
    .replace(/ ?\n[\s]*/gu, "\n")
    .trim()
    .slice(0, INTRO_MAX);

/** The most UTF-16 units a message holds; the composer counts toward it and refuses to send past it. */
export const MESSAGE_MAX = 4000;

/** Where one of this member's messages stands; another person's message is always "sent". */
export type Delivery = "sending" | "sent" | "failed";

/** The only reactions the server takes (apps/chat-server-policy QUICK_REACTIONS, Element's quick reactions), named. */
export const QUICK_REACTIONS = {
  "\u{1F44D}": "Thumbs up",
  "\u{1F44E}": "Thumbs down",
  "\u{1F604}": "Grinning face with smiling eyes",
  "\u{1F389}": "Party popper",
  "\u{1F615}": "Confused face",
  "\u2764\uFE0F": "Red heart",
  "\u{1F680}": "Rocket",
  "\u{1F440}": "Eyes",
} as const;
export type QuickReaction = keyof typeof QUICK_REACTIONS;
export const isQuickReaction = (key: unknown): key is QuickReaction =>
  typeof key === "string" && Object.hasOwn(QUICK_REACTIONS, key);

/** One reaction under a message: whether this member gave it, and the chat ids of the others who did. */
export type Reaction = { readonly key: QuickReaction; readonly mine: boolean; readonly others: readonly string[] };

/**
 * An attached file, end-to-end encrypted like the text: `name` is its file name, also an image's alt text; `image`
 * is a picture this page shows inline (INLINE_TYPES), anything else is a download; `progress` is the upload's share
 * sent, 0 to 1, until this member's upload is done (0 again once it failed), else null.
 */
export type Attachment = {
  readonly kind: "file";
  readonly name: string;
  readonly size: number | null;
  readonly image: boolean;
  readonly progress: number | null;
};

/**
 * A line of the conversation: text, a file, a message this browser cannot read, or one its sender deleted. Text is
 * never markup. `replyTo` is the id of the message it answers; that message shows only once it is loaded here.
 */
export type Message = {
  readonly id: string;
  readonly mine: boolean;
  readonly at: number;
  readonly delivery: Delivery;
  readonly reactions: readonly Reaction[];
  readonly replyTo: string | null;
} & (
  | { readonly kind: "text"; readonly text: string }
  | Attachment
  | { readonly kind: "unreadable" }
  | { readonly kind: "deleted" }
);

/** The largest file a message carries: Synapse's max_upload_size (deploy/services/matrix/homeserver.yaml), 25 MiB. */
export const ATTACHMENT_MAX = 25 * 1024 * 1024;

/**
 * The pictures shown inline: the formats packages/picture-metadata strips before sending, read from the bytes. Never
 * SVG, which can carry script; every other file is only downloaded.
 */
export const INLINE_TYPES: readonly string[] = ["image/jpeg", "image/png", "image/webp", "image/avif"];

/**
 * Why a file was not sent: past ATTACHMENT_MAX; a picture whose metadata cannot be stripped (a moving one, or one
 * whose structure does not parse), which is never sent with it; or the upload or the send itself failed.
 */
export type SendFileOutcome = "started" | "too_large" | "picture_refused" | "location_risk" | "failed";

/** A copy of the chosen files: a file input's list is live and empties when the input is cleared. */
export function attachedFiles(files: ArrayLike<File> | Iterable<File> | null | undefined): File[] {
  return files == null ? [] : Array.from(files);
}

/** A file name as the conversation shows it: no format or control characters, at most 200 characters, never empty. */
export const shownName = (name: string): string =>
  name
    .replace(/[\p{Cf}\p{Cc}]/gu, "")
    .trim()
    .slice(0, 200) || "file";

/** "1.2 MB" for a file's size, in decimal units as browsers show downloads. */
export const sizeLabel = (bytes: number): string =>
  new Intl.NumberFormat("en", {
    style: "unit",
    unit: bytes < 1e6 ? "kilobyte" : "megabyte",
    maximumFractionDigits: 1,
  }).format(bytes < 1e6 ? Math.max(1, Math.round(bytes / 1e3)) : bytes / 1e6);

/**
 * - request: this member is invited; only the intro shows until they accept or decline;
 * - waiting: the other person has not accepted yet; nothing can be sent until both are in;
 * - they_left: the other person left, or declined;
 * - blocked: this member blocked the other person; the server takes no message either way;
 * - waiting_for_encryption: this browser's encryption is not on for the room yet;
 * - verified_changed: a verified person's identity changed; nothing is sent until the member withdraws the verification
 *   (withdrawVerification), which accepts the new identity unverified. A new verification cannot start first, since the
 *   SDK will not encrypt to the new identity;
 * - key_changed: the other person's security key changed since this member's browsers first saw it; nothing is sent
 *   until the member accepts it, since a server of ours could have reset it;
 * - on: the composer sends.
 */
export type Composer =
  | "request"
  | "waiting"
  | "they_left"
  | "blocked"
  | "waiting_for_encryption"
  | "verified_changed"
  | "key_changed"
  | "on";

export function composerOf(facts: {
  readonly mine: "join" | "invite";
  readonly other: "join" | "invite" | "out";
  readonly encryptionOn: boolean;
  readonly verifiedChanged: boolean;
  readonly keyChanged: boolean;
  readonly blocked: boolean;
}): Composer {
  if (facts.mine === "invite") return "request";
  if (facts.other === "out") return "they_left";
  if (facts.blocked) return "blocked";
  if (facts.other === "invite") return "waiting";
  if (facts.verifiedChanged) return "verified_changed";
  if (facts.keyChanged) return "key_changed";
  return facts.encryptionOn ? "on" : "waiting_for_encryption";
}

/** One-to-one, invite-only and Megolm-encrypted; anything else is never listed, opened, accepted or sent in. */
export const availableOf = (facts: {
  readonly joinRule: unknown;
  readonly people: number;
  readonly algorithm: unknown;
}): boolean => facts.joinRule === "invite" && facts.people <= 2 && facts.algorithm === "m.megolm.v1.aes-sha2";

/** One of the 7 emoji both people compare, with its name. */
export type SasEmoji = { readonly symbol: string; readonly name: string };

/**
 * Verifying the other person, in this conversation:
 * - waiting: for the other person to accept this member's request, or, once accepted, for the codes;
 * - incoming: the other person asks; `accept` or `decline`;
 * - compare: both sides show the same 7 emoji, or the same three 4-digit numbers; `match` or `mismatch`;
 * - confirmed: this member said they match, and the other person is still to say so;
 * - done: verified; `dismiss` clears the note;
 * - cancelled: it stopped, `mismatch` when the codes differed (a warning sign); `dismiss` clears the note.
 */
export type Verification =
  | { readonly kind: "waiting"; readonly cancel: () => void }
  | { readonly kind: "incoming"; readonly accept: () => Promise<boolean>; readonly decline: () => void }
  | {
      readonly kind: "compare";
      readonly emoji: readonly SasEmoji[] | null;
      readonly decimal: readonly [number, number, number] | null;
      readonly match: () => Promise<boolean>;
      readonly mismatch: () => void;
    }
  | { readonly kind: "confirmed"; readonly cancel: () => void }
  | { readonly kind: "done"; readonly dismiss: () => void }
  | { readonly kind: "cancelled"; readonly mismatch: boolean; readonly dismiss: () => void };

/** What a member can report someone for (apps/api REASONS), with the words the form shows. */
export const REPORT_REASONS = {
  spam: "Spam",
  harassment: "Harassment or bullying",
  sexual: "Unwanted sexual content",
  misleading: "Impersonation or a scam",
  violation: "Something illegal or against the rules",
  other: "Something else",
} as const;
export type ReportReason = keyof typeof REPORT_REASONS;
/** The most earlier messages a report may carry as context. */
export const REPORT_CONTEXT = 5;

/** A message as a report carries it: the text this browser decrypted. */
export type ReportedLine = { readonly mine: boolean; readonly at: number; readonly text: string };
export type ChatReport = {
  readonly reason: ReportReason;
  readonly message?: ReportedLine;
  readonly earlier: readonly ReportedLine[];
};
export type ReportOutcome = "reported" | "rate_limited" | "failed";

/** The door's block and report of a chat partner, which apps/api makes as from their profile. */
export type SafetyDoor = {
  /** Deletes a file this member sent from the server (the door's POST /media/delete); true once gone. */
  readonly deleteMedia: (mediaId: string) => Promise<boolean>;
  readonly block: (chatId: string) => Promise<boolean>;
  readonly report: (chatId: string, report: ChatReport) => Promise<ReportOutcome>;
};

/** The block or report panel in a conversation: asked from its options or a message, and a report's outcome. */
export type Safety = { kind: "block" } | { kind: "report"; messageId: string | null } | { kind: "reported" };

export type ConversationView = {
  readonly conversation: Conversation;
  /** A verification with the other person under way here, or its outcome; null for none. */
  readonly verification: Verification | null;
  /** Empty while the composer is a request: the invitee sees accept or decline, and the intro, before any text. */
  readonly messages: readonly Message[];
  /** The request's one intro, as this browser decrypted it, while the composer is a request; null for none (yet). */
  readonly intro: string | null;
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
  /**
   * Sends a request: a new encrypted room with this person invited and, unless blank, `intro` (at most INTRO_MAX) as
   * its one message. Null when the room was not made.
   */
  readonly start: (chatId: string, intro?: string) => Promise<ConversationId | null>;
  readonly accept: (id: ConversationId) => Promise<boolean>;
  readonly decline: (id: ConversationId) => Promise<boolean>;
  /** Accepts the other person's changed security key (key_changed); only the member's own press calls it. */
  readonly acceptKey: (id: ConversationId) => Promise<boolean>;
  /** Asks the other person to compare security codes (a joined conversation, composer on or key_changed). */
  readonly verify: (id: ConversationId) => Promise<boolean>;
  /** Whether this member already reviewed the reset `chatId` made at `at` (Partner.keyResetAt), in any browser. */
  readonly resetReviewed: (chatId: string, at: number) => boolean;
  /** Records that this member reviewed that reset, so no browser of theirs shows its notice again; false if not kept. */
  readonly reviewReset: (chatId: string, at: number) => Promise<boolean>;
  /** Withdraws the verification of a person whose identity changed (verified_changed); only the member's press calls it. */
  readonly withdrawVerification: (id: ConversationId) => Promise<boolean>;
  /**
   * Sends only while the composer is on, and at most MESSAGE_MAX long; `replyTo` answers a sent message here. True once
   * the message is in the conversation as "sending"; false when nothing was sent.
   */
  readonly send: (id: ConversationId, text: string, replyTo?: string) => Promise<boolean>;
  /** Adds this member's `key` to a sent message, or takes it back when they gave it already; only while on. */
  readonly react: (id: ConversationId, messageId: string, key: QuickReaction) => Promise<boolean>;
  /** Deletes one of this member's own sent messages, for both people; only while on. */
  readonly remove: (id: ConversationId, messageId: string) => Promise<boolean>;
  /**
   * Strips a picture's metadata (packages/picture-metadata), encrypts the file in this browser, uploads the ciphertext
   * and sends it as an encrypted m.image or m.file, only while the composer is on; a failed upload is retried with `retry`.
   */
  readonly sendFile: (id: ConversationId, file: File) => Promise<SendFileOutcome>;
  /**
   * A file message's content: downloaded, decrypted in this browser and checked against its SHA-256 hash. An inline
   * picture comes with its image type; any other file as application/octet-stream, so nothing renders it. Null when
   * it cannot be read, or its hash does not match.
   */
  readonly openFile: (id: ConversationId, messageId: string) => Promise<Blob | null>;
  /** Sends a "failed" message of this member's again; false when there is no such message or it could not start. */
  readonly retry: (id: ConversationId, messageId: string) => Promise<boolean>;
  readonly older: (id: ConversationId) => Promise<void>;
  /** Every joined conversation with all of its messages this browser can load and decrypt, oldest first. */
  readonly history: () => Promise<readonly ConversationHistory[]>;
  /** Blocks the other person across unset, then ignores them here and leaves; false when the block was not made. */
  readonly block: (id: ConversationId) => Promise<boolean>;
  /**
   * Reports the other person; with `messageId`, that message's text and up to `earlier` (at most REPORT_CONTEXT) sent
   * messages before it, as this browser decrypted them.
   */
  readonly report: (
    id: ConversationId,
    reason: ReportReason,
    messageId: string | null,
    earlier: number,
  ) => Promise<ReportOutcome>;
};

export type ConversationHistory = { readonly with: string; readonly messages: readonly Message[] };

/**
 * "Download my messages": the decrypted history as the JSON file the browser saves, made and kept on the device.
 * Only sent messages; `name` is the partner's public name when the door knew one.
 */
export function historyFile(
  conversations: readonly (ConversationHistory & { readonly name: string | null })[],
  exportedAt: number,
): string {
  return JSON.stringify(
    {
      exportedAt: new Date(exportedAt).toISOString(),
      conversations: conversations.map((c) => ({
        with: c.with,
        name: c.name,
        messages: c.messages
          .filter((m) => m.delivery === "sent")
          .map((m) => ({
            id: m.id,
            at: new Date(m.at).toISOString(),
            from: m.mine ? "me" : "them",
            kind: m.kind,
            ...(m.kind === "text" ? { text: m.text } : {}),
            ...(m.kind === "file" ? { file: m.name } : {}),
            replyTo: m.replyTo,
            reactions: m.reactions.map((r) => ({ key: r.key, mine: r.mine, others: r.others.length })),
          })),
      })),
    },
    null,
    2,
  );
}

/** A run of a message's text: plain, or an http(s) link with the address to open. */
export type TextPart = { readonly text: string; readonly href: string | null };

const LINK = /https?:\/\/[^\s<>"]+/giu;
// Punctuation that ends a sentence, not the address it follows.
const TRAILING = /[.,;:!?)\]}'"]+$/u;

function webHref(raw: string): string | null {
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

/** `text` cut into plain runs and http(s) links; no other scheme is ever a link, and nothing is markup. */
export function linkParts(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let at = 0;
  for (const match of text.matchAll(LINK)) {
    const raw = match[0].replace(TRAILING, "");
    const href = webHref(raw);
    if (href === null || match.index < at) continue;
    if (match.index > at) parts.push({ text: text.slice(at, match.index), href: null });
    parts.push({ text: raw, href });
    at = match.index + raw.length;
  }
  if (at < text.length) parts.push({ text: text.slice(at), href: null });
  return parts;
}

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
