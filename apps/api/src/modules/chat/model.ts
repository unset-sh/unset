// The chat routes' request and response schemas. The patterns are the domain's, so a schema and its parser agree.
import { t } from "elysia";
import { LOCALPART } from "../../domains/chat/account.ts";
import { DOOR_STATE } from "../../domains/chat/ticket.ts";
import { Problem } from "../../shared/http/problem.ts";
import { REASONS } from "../../shared/reports/report.ts";
import { closed } from "../../shared/http/schema.ts";

/**
 * `stepUp`: the member chose their recovery key, so the unset.sh passkey step-up gates even with a chat passkey.
 * `reset`: "Start setup again"'s ticket, gated by an assertion made for this `state` (`chatReset`). `forceReset`:
 * "Lost your passkey and recovery key?"'s ticket, gated the same way. At most one of the two.
 */
export const TicketRequest = closed({
  state: t.String({ pattern: DOOR_STATE.source }),
  stepUp: t.Optional(t.Boolean()),
  reset: t.Optional(t.Literal(true)),
  forceReset: t.Optional(t.Literal(true)),
});
export const HistoryForbidden = Problem(403, ["untrusted_origin", "passkey_missing", "passkey_required"]);
/** chat-envelope refuses a token longer than 4096 characters, so none is answered. */
export const ReportedBody = closed({ reported: t.Literal(true) });
export const Ticket = closed({
  ticket: t.String({ minLength: 1, maxLength: 4096 }),
});
export const Contact = closed({
  localpart: t.String({ pattern: LOCALPART.source }),
});
/** `friend`: the request will be accepted at once, so the page offers a message rather than a request. */
/** A new member may start a conversation only with someone who follows them (GET /me/trust). */
export const NewMemberLimit = Problem(403, ["untrusted_origin", "new_member_limit"]);
export const DoorContact = closed({
  localpart: t.String({ pattern: LOCALPART.source }),
  friend: t.Boolean(),
});
export const Count = closed({ unread: t.Nullable(t.Integer({ minimum: 0 })) });
export const SetupState = closed({
  state: t.Union([t.Literal("not_started"), t.Literal("key_saved"), t.Literal("ready"), t.Literal("needs_attention")]),
});
/** The path's member, named `actor` as on every `/users/:actor` route, but only a full DID. */
export const ActorDidParam = t.Object({ actor: t.String({ maxLength: 2048 }) });

export const NoSession = Problem(401, ["no_session"]);
export const TicketForbidden = Problem(403, ["untrusted_origin", "chat_closed", "passkey_missing", "passkey_required"]);
export const ChatUnavailable = Problem(503, ["chat_unavailable"]);
/** An unknown DID and a member with no ready chat account both answer this, byte for byte. */
export const NoContact = Problem(404, ["not_found"]);

/** The door's signed lookup (domains/chat/door-ask.ts); chat-envelope refuses anything longer. */
export const DoorEnvelope = closed({
  envelope: t.String({ minLength: 1, maxLength: 4096 }),
});
/** Lexicon displayName is at most 640 bytes; a handle is at most 253 characters. */
export const PartnerName = closed({
  name: t.String({ minLength: 1, maxLength: 640 }),
  handle: t.Optional(t.String({ minLength: 1, maxLength: 253 })),
  official: t.Boolean(),
  /** The partner is a new member, still under the new-account limits. */
  newMember: t.Optional(t.Literal(true)),
  /** The partner reset their chat key, having lost their passkey and recovery key, within the last 30 days. */
  keyResetAt: t.Optional(t.String({ format: "date-time" })),
});
/** A door envelope that does not verify, names other fields, or was used before. */
export const DoorRefused = Problem(401, ["door_refused"]);
export const DoorUnavailable = Problem(503, ["chat_unavailable", "authorization_unavailable", "trust_unavailable"]);
export const DeviceEnded = closed({ ended: t.Literal(true) });
export const MediaDeleted = closed({ deleted: t.Literal(true) });
export const PasskeysRecorded = closed({ recorded: t.Literal(true) });
/** WebAuthn's JSON encoding of bytes: base64url, no padding. */
const B64 = (maxLength: number) => t.String({ pattern: "^[A-Za-z0-9_-]+$", maxLength });
/**
 * An assertion as the chat page sends it (apps/chat core/webauthn.ts), its extension results empty: the PRF output
 * stays in the browser.
 */
export const DoorPasskeyCheck = closed({
  envelope: t.String({ minLength: 1, maxLength: 4096 }),
  assertion: closed({
    id: B64(1366),
    rawId: B64(1366),
    type: t.Literal("public-key"),
    response: closed({
      clientDataJSON: B64(2048),
      authenticatorData: B64(2048),
      signature: B64(1024),
      userHandle: t.Optional(B64(128)),
    }),
    clientExtensionResults: closed({}),
  }),
});
export const PasskeyVerified = closed({ credentialId: B64(1366) });
export const PasskeyCheckRefused = Problem(401, ["passkey_refused"]);
export const SetupRecorded = closed({ recorded: t.Literal(true) });
/** A chat passkey's credential id, as the door keeps it. */
export const ChatPasskeyIdParam = t.Object({
  id: t.String({ maxLength: 1366 }),
});
export const ChatPasskeys = closed({
  data: t.Array(
    closed({
      id: t.String({ pattern: "^[A-Za-z0-9_-]{16,1366}$" }),
      createdAt: t.String({ format: "date-time" }),
      lastUsedAt: t.Nullable(t.String({ format: "date-time" })),
      unlocks: t.Boolean(),
    }),
  ),
});
export const ChatPasskeyForbidden = Problem(403, ["untrusted_origin", "passkey_required"]);
export const ChatServerUnavailable = Problem(503, ["chat_unavailable"]);
/** `busy`: serve.ts holds only so many copies at once. */
export const SpaceCopyUnavailable = Problem(503, ["chat_unavailable", "busy"]);

/** What the reporter's browser decrypted; the composer holds 4000 characters. */
const ReportedLine = closed({
  mine: t.Boolean(),
  at: t.Integer({ minimum: 0, maximum: 8_640_000_000_000_000 }),
  text: t.String({ minLength: 1, maxLength: 4000 }),
});
/** The door's `report` envelope, and beside it what the reporter chose to send: one message, up to 5 before it. */
export const DoorReport = closed({
  envelope: t.String({ minLength: 1, maxLength: 4096 }),
  reason: t.UnionEnum(REASONS),
  message: t.Optional(ReportedLine),
  earlier: t.Array(ReportedLine, { maxItems: 5 }),
});
export const Blocked = closed({ on: t.Literal(true) });
export const DoorSafetyRefused = {
  400: Problem(400, ["invalid_request", "self"]),
  401: Problem(401, ["door_refused", "session_ended"]),
  403: Problem(403, ["untrusted_origin", "scope_missing"]),
  404: NoContact,
  409: Problem(409, ["inbox_missing"]),
  502: Problem(502, ["failed"]),
  503: Problem(503, ["busy", "chat_unavailable", "pds_unreachable", "reports_unavailable"]),
};

/** A key copy's file is at most 5 MiB (packages/lexicons/lexicons/sh/unset/chat/keyBackup.json), carried as base64url. */
export const SPACE_COPY_FILE_LENGTH = Math.ceil((5 * 1024 * 1024 * 4) / 3);
const SpaceCopyFile = t.String({
  pattern: "^[A-Za-z0-9_-]+$",
  minLength: 1,
  maxLength: SPACE_COPY_FILE_LENGTH,
});
const KeyCount = t.Integer({ minimum: 0, maximum: 10_000_000 });
/** The door's `space_copy` ask to save, and beside it the file the member's browser encrypted with its key count. */
export const DoorSpaceCopy = closed({
  envelope: t.String({ minLength: 1, maxLength: 4096 }),
  file: SpaceCopyFile,
  keyCount: KeyCount,
});
export const SpaceCopyStatus = closed({
  available: t.Boolean(),
  writable: t.Boolean(),
  savedAt: t.Nullable(t.String({ format: "date-time" })),
  keyCount: t.Nullable(KeyCount),
});
export const SpaceCopySaved = closed({ saved: t.Literal(true) });
export const SpaceCopyFileBody = closed({ file: SpaceCopyFile });
