// The graph routes' request and response schemas.
import { t } from "elysia";
import { Problem } from "../../shared/http/problem.ts";
import { closed, HandleNames } from "../../shared/http/schema.ts";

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
export const IdentityBody = closed({ did: Did, ...HandleNames });
export const KindParams = t.Object({ actor: Did, kind: Kind });
/** A friendship as the relationship names it (./ended.ts `nameText`): whose request it is, and its id. */
const Friendship = t.String({ minLength: 1, maxLength: "theirs:".length + 128 });
export const EndQuery = t.Object({ friendship: t.Optional(Friendship) });
/** A friend request as the inbox names it (./ended.ts `shownAs`), sent back as it is to answer that one. */
const RequestName = t.String({ minLength: 1, maxLength: "cid:".length + 128 });
export const DidParams = t.Object({ did: Did });

/**
 * The caller's side of each relationship with an account: none, asked and waiting, or accepted; and whether the
 * caller blocked or muted it. `friendship` names the friendship or the request that waits, for ending exactly that one.
 */
export const RelationshipBody = closed({
  follow: State,
  friend: State,
  friendship: t.Optional(Friendship),
  blocked: t.Boolean(),
  muted: t.Boolean(),
});
/** `waiting`: it holds on unset from now on, and a data server that did not answer is still to be told. */
const waiting = t.Optional(t.Literal(true));
export const SafetyBody = closed({ on: t.Boolean(), waiting });
export const StateBody = closed({ state: State, waiting });
/** `friendship` as in the relationship, where the answer knows it. */
export const AskedBody = closed({ state: State, friendship: t.Optional(Friendship) });

const Person = {
  did: Did,
  ...HandleNames,
  displayName: t.Optional(t.String()),
};
export const InboxQuery = t.Object({ cursor: t.Optional(t.String({ minLength: 1, maxLength: 512 })) });

/**
 * One part of the inbox. `cursor` is present when writers are left; send it back as `?cursor=` for the next part.
 * `incomplete` is present when somebody in this part could not be read, so their request may be missing.
 */
export const InboxBody = closed({
  cursor: t.Optional(t.String()),
  incomplete: t.Optional(t.Literal(true)),
  requests: t.Array(
    closed({
      ...Person,
      kind: Asked,
      request: RequestName,
      createdAt: t.String(),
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
  request: RequestName,
  answer: t.UnionEnum(["approved", "denied"]),
});
export const AnsweredBody = closed({ ...AnswerBody.properties, waiting });
export const ChosenBody = closed({ members: t.Array(Did, { maxItems: 1000 }) });

export const GraphRefused = {
  400: Problem(400, ["invalid_request", "self"]),
  401: Problem(401, ["no_session", "session_ended"]),
  403: Problem(403, ["untrusted_origin", "forbidden", "scope_missing", "blocked", "requests_closed"]),
  409: Problem(409, ["inbox_missing", "chosen_full", "already_friends", "friendship_changed"]),
  /** A new member used today's follows or friend requests (GET /me/trust). */
  429: Problem(429, ["new_member_limit"]),
  502: Problem(502, ["failed"]),
  503: Problem(503, ["authorization_unavailable", "busy", "pds_unreachable", "trust_unavailable"]),
} as const;
