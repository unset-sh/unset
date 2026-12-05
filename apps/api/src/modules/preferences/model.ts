// The preferences routes' request and response schemas (lexicons/sh/unset/actor/preferences.json).
import { t } from "elysia";
import { AUDIENCES } from "../../domains/profile/preferences.ts";
import { Problem } from "../../server/problem.ts";
import { closed } from "../../server/schema.ts";

const fields = {
  /** Who may send a friend request. */
  friendRequests: t.UnionEnum(["anyone", "followers", "nobody"]),
  /** Who apps may show the follower count to. */
  followerCount: t.UnionEnum(AUDIENCES),
  /** A public copy of each follow in the member's repo, as Bluesky keeps them. */
  publicFollows: t.Boolean(),
  /** A public copy of each accepted friendship in the member's repo. */
  publicFriends: t.Boolean(),
  searchCategory: t.UnionEnum(["web", "images", "videos", "news"]),
  searchLanguage: t.String({ minLength: 2, maxLength: 35, pattern: "^(default|[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)$" }),
  searchFreshness: t.UnionEnum(["anytime", "day", "month", "year"]),
  searchSafeSearch: t.Union([t.Literal(0), t.Literal(1), t.Literal(2)]),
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
