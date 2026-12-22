// The graph routes' request and response schemas.
import { t } from "elysia";
import { Problem } from "../../server/http/problem.ts";
import { closed } from "../../server/http/schema.ts";

const Did = t.String({
  minLength: 8,
  maxLength: 2048,
  pattern: "^did:[a-z]+:[A-Za-z0-9._:%-]+$",
});
const State = t.UnionEnum(["none", "pending", "accepted"]);
const Kind = t.UnionEnum(["follow", "friend"]);
/** The only kind that waits for an answer: a follow is made at once. */
const Asked = t.Literal("friend");

export const ActorParams = t.Object({ actor: Did });
/** A handle or a DID. */
export const ActorText = t.Object({
  actor: t.String({ minLength: 3, maxLength: 2048 }),
});
/** `handle` is absent when it could not be checked. */
export const IdentityBody = closed({ did: Did, handle: t.Optional(t.String()) });
export const KindParams = t.Object({ actor: Did, kind: Kind });
export const DidParams = t.Object({ did: Did });

/**
 * The caller's side of each relationship with an account: none, asked and waiting, or accepted; and whether the
 * caller blocked or muted it.
 */
export const RelationshipBody = closed({
  follow: State,
  friend: State,
  blocked: t.Boolean(),
  muted: t.Boolean(),
});
export const SafetyBody = closed({ on: t.Boolean() });
export const StateBody = closed({ state: State });

const Person = {
  did: Did,
  handle: t.Optional(t.String()),
  displayName: t.Optional(t.String()),
};
export const InboxQuery = t.Object({ cursor: t.Optional(t.String({ minLength: 1, maxLength: 512 })) });

/** One part of the inbox. `cursor` is present when writers are left; send it back as `?cursor=` for the next part. */
export const InboxBody = closed({
  cursor: t.Optional(t.String()),
  /** `newMember`: the asker is a new member, still under the new-account limits. */
  requests: t.Array(
    closed({
      ...Person,
      kind: Asked,
      createdAt: t.String(),
      newMember: t.Optional(t.Literal(true)),
    }),
  ),
  notices: t.Array(
    closed({
      ...Person,
      kind: t.UnionEnum(["follow-accepted", "follow-ended", "friend-accepted", "friend-ended", "follower-removed"]),
      createdAt: t.String(),
    }),
  ),
});
export const HiddenBody = closed({
  blocked: t.Array(closed(Person)),
  muted: t.Array(closed(Person)),
});
export const AnswerBody = closed({
  did: Did,
  kind: Asked,
  answer: t.UnionEnum(["approved", "denied"]),
});
export const ChosenBody = closed({ members: t.Array(Did, { maxItems: 1000 }) });

export const GraphRefused = {
  400: Problem(400, ["invalid_request", "self"]),
  401: Problem(401, ["no_session", "session_ended"]),
  403: Problem(403, ["untrusted_origin", "forbidden", "scope_missing", "blocked", "requests_closed"]),
  409: Problem(409, ["inbox_missing", "chosen_full"]),
  /** A new member used today's follows or friend requests (GET /me/trust). */
  429: Problem(429, ["new_member_limit"]),
  502: Problem(502, ["failed"]),
  503: Problem(503, ["authorization_unavailable", "pds_unreachable", "trust_unavailable"]),
} as const;
