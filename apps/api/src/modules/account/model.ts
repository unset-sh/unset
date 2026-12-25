// The account routes' answers: the data export's body and each route's refusals.
import { t } from "elysia";
import { Problem } from "../../shared/http/problem.ts";
import { closed } from "../../shared/http/schema.ts";

/**
 * No session (401); the origin gate, a denial, a session older than a day, no passkey confirmed in the last five
 * minutes, or a PDS that does not let this sign-in delete the records there (403); no decision, records on the member's PDS that could not all be deleted, or an erasure that did
 * not finish (503); each but a deletion that is not as the caller said (409) of which may be tried again.
 */
export const DeleteRefused = {
  401: Problem(401, ["no_session", "session_ended"]),
  403: Problem(403, [
    "untrusted_origin",
    "forbidden",
    "sign_in_again",
    "passkey_required",
    "deletion_waiting",
    "records_refused",
  ]),
  409: Problem(409, ["deletion_changed"]),
  503: Problem(503, ["authorization_unavailable", "failed", "records_failed"]),
} as const;

const date = t.String({ format: "date-time" });
const maybe = t.Nullable;

/** Everything unset.sh keeps about the caller (modules/account/export.ts); never a token, secret or key. */
export const ExportBody = closed({
  account: closed({
    did: t.String(),
    joinedAt: date,
    agreed: maybe(closed({ terms: t.String(), privacy: t.String(), at: date })),
    emailCheckedAt: maybe(date),
    securityEmail: maybe(closed({ address: t.String(), verifiedAt: maybe(date) })),
    authenticatorApp: t.Boolean(),
  }),
  signIns: t.Array(
    closed({
      browser: t.String(),
      thisBrowser: t.Boolean(),
      signedInAt: date,
      lastActiveAt: date,
      address: maybe(t.String({ minLength: 1, maxLength: 39 })),
    }),
  ),
  passkeys: t.Array(closed({ name: maybe(t.String()), createdAt: maybe(date), backedUp: t.Boolean() })),
  agentConsents: t.Array(
    closed({ clientId: t.String(), scopes: t.Array(t.String()), createdAt: maybe(date), updatedAt: maybe(date) }),
  ),
  notifications: t.Array(
    closed({
      reason: t.String(),
      topic: maybe(t.String()),
      text: maybe(t.String()),
      plugin: maybe(t.String()),
      createdAt: date,
      seenAt: maybe(date),
    }),
  ),
  notificationEvents: t.Array(closed({ reason: t.String(), handledAt: date })),
  notificationSettings: t.Array(closed({ sender: t.String(), show: t.Boolean(), badge: t.Boolean() })),
  searchAndAi: maybe(
    closed({
      searchEngines: t.Boolean(),
      aiSearch: t.Boolean(),
      searchTitle: maybe(t.String()),
      searchDescription: maybe(t.String()),
      updatedAt: date,
    }),
  ),
  newMemberLimits: maybe(closed({ state: t.String(), liftsAt: date })),
  chat: maybe(closed({ state: t.String(), setup: t.String(), historyDeletedAt: maybe(date), keyResetAt: maybe(date) })),
  communities: t.Array(closed({ group: t.String(), updatedAt: date })),
  removals: t.Array(closed({ ended: t.String(), with: t.String(), askedAt: date })),
  plugins: t.Array(
    closed({
      name: t.String(),
      installed: maybe(
        closed({ enabled: t.Boolean(), operations: t.Array(t.String()), author: t.Optional(t.String()) }),
      ),
      values: t.Record(t.String(), t.Unknown()),
    }),
  ),
  spaces: t.Array(
    t.Union([
      closed({
        space: t.String(),
        available: t.Literal(true),
        records: t.Array(closed({ collection: t.String(), rkey: t.String(), value: t.Unknown() })),
      }),
      closed({ space: t.String(), available: t.Literal(false) }),
    ]),
  ),
  chatServer: maybe(
    t.Union([
      closed({
        available: t.Literal(true),
        devices: t.Array(closed({ name: maybe(t.String()), lastSeenAt: maybe(date) })),
        joinedRooms: t.Integer({ minimum: 0 }),
      }),
      closed({ available: t.Literal(false) }),
    ]),
  ),
  coverage: closed({
    incomplete: t.Array(
      closed({
        section: t.Union([t.Literal("spaces"), t.Literal("chatServer")]),
        space: maybe(t.String()),
        missing: t.String(),
      }),
    ),
    outside: t.Array(t.String()),
  }),
  sections: t.Record(
    t.String(),
    closed({
      source: t.Union([t.Literal("unset"), t.Literal("your PDS"), t.Literal("chat server")]),
      kept: t.String(),
    }),
  ),
});

/**
 * No session (401); the origin gate, a denial, a session older than a day, or no confirmation in the last five minutes
 * (403); no decision (503).
 */
export const ExportRefused = {
  401: Problem(401, ["no_session"]),
  403: Problem(403, ["untrusted_origin", "forbidden", "sign_in_again", "passkey_required"]),
  503: Problem(503, ["authorization_unavailable", "busy"]),
} as const;

const DeletionTimes = {
  id: t.String(),
  requestedAt: date,
  deletableFrom: date,
  expiresAt: date,
};

/** A pending deletion request: its id, which a cancel names, and its times. */
export const DeletionRequestBody = closed(DeletionTimes);

/** The caller's pending request, if any, their deletion that has begun and is not over, how long a new one would wait and stay usable, and what deletion removes. */
export const DeletionStateBody = closed({
  request: maybe(closed(DeletionTimes)),
  begun: maybe(closed({ at: date, signInUntil: maybe(date) })),
  waitS: t.Integer({ minimum: 1 }),
  windowS: t.Integer({ minimum: 1 }),
  deleted: t.Array(t.String()),
  kept: t.Array(t.String()),
});

/**
 * No session (401); the origin gate, a denial, no sign-in in the last ten minutes, or a member who can delete now
 * without a request (403); no decision (503).
 */
export const DeletionRequestRefused = {
  401: Problem(401, ["no_session"]),
  403: Problem(403, ["untrusted_origin", "forbidden", "sign_in_again", "not_needed"]),
  503: Problem(503, ["authorization_unavailable"]),
} as const;

/** No session (401); the origin gate or a denial (403); no pending request (404); no decision (503). */
export const DeletionCancelRefused = {
  401: Problem(401, ["no_session"]),
  403: Problem(403, ["untrusted_origin", "forbidden"]),
  404: Problem(404, ["not_found"]),
  409: Problem(409, ["deletion_begun"]),
  503: Problem(503, ["authorization_unavailable"]),
} as const;
