// The preferences routes' request and response schemas (lexicons/sh/unset/actor/preferences.json).
import { t } from "elysia";
import { AUDIENCES } from "../../domains/profile/preferences.ts";
import { Problem } from "../../server/problem.ts";
import { closed } from "../../server/schema.ts";

const fields = {
  /** Who becomes a follower: at once, or after the member approves. */
  follows: t.UnionEnum(["anyone", "approval"]),
  /** Who may send a friend request. */
  friendRequests: t.UnionEnum(["anyone", "followers", "nobody"]),
  /** Who apps may show the follower count to. */
  followerCount: t.UnionEnum(AUDIENCES),
  /** A public copy of each follow in the member's repo, as Bluesky keeps them. */
  publicFollows: t.Boolean(),
  /** A public copy of each accepted friendship in the member's repo. */
  publicFriends: t.Boolean(),
};

export const PreferencesBody = closed(fields);
export const PreferencesEditBody = closed(
  Object.fromEntries(Object.entries(fields).map(([key, schema]) => [key, t.Optional(schema)])) as {
    [K in keyof typeof fields]: ReturnType<typeof t.Optional<(typeof fields)[K]>>;
  },
);
export const PreferencesRefused = {
  401: Problem(401, ["no_session", "session_ended"]),
  403: Problem(403, ["untrusted_origin", "forbidden", "scope_missing"]),
  503: Problem(503, ["authorization_unavailable", "pds_unreachable"]),
} as const;
export const PreferencesFailed = Problem(502, ["failed"]);
export const BadBody = Problem(400, ["invalid_request"]);
