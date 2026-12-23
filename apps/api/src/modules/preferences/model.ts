// The preferences routes' request and response schemas (packages/lexicons/lexicons/sh/unset/actor/preferences.json).
import { t } from "elysia";
import { AUDIENCES, EXTERNAL_CONTENT, PICTURE_CHOICES } from "../../shared/records/preferences.ts";
import { Problem } from "../../shared/http/problem.ts";
import { closed } from "../../shared/http/schema.ts";

/**
 * Two lists of 500 names, up to 100 characters each. JSON may encode one supplementary Unicode character as
 * two six-byte escapes: 1,200,000 bytes for names, plus array syntax and the other bounded preference fields.
 * Keep this exception local to PATCH /me/preferences; ordinary routes retain the server's 32 KiB cap.
 */
export const MAX_PREFERENCES_BODY_BYTES = 1280 * 1024;

const EngineNames = t.Array(
  t.String({ minLength: 1, maxLength: 100, pattern: "^(?!\\s)(?!.*\\s$)[^,\\u0000-\\u001f\\u007f]+$" }),
  { maxItems: 500, uniqueItems: true },
);
const pictureChoices = {
  nudity: t.UnionEnum(PICTURE_CHOICES),
  sexual: t.UnionEnum(PICTURE_CHOICES),
  porn: t.UnionEnum(PICTURE_CHOICES),
  graphicMedia: t.UnionEnum(PICTURE_CHOICES),
};
const fields = {
  /** Who may send a friend request. */
  friendRequests: t.UnionEnum(["anyone", "followers", "nobody"]),
  /** Who apps may show the follower count to. */
  followerCount: t.UnionEnum(AUDIENCES),
  /** A public copy of each follow in the member's repo, as Bluesky keeps them. */
  publicFollows: t.Boolean(),
  /** A public copy of each accepted friendship in the member's repo. */
  publicFriends: t.Boolean(),
  searchCategory: t.UnionEnum([
    "web",
    "images",
    "videos",
    "news",
    "map",
    "music",
    "it",
    "science",
    "files",
    "social media",
    "other",
  ]),
  searchEnabledEngines: EngineNames,
  searchDisabledEngines: EngineNames,
  searchLanguage: t.String({ minLength: 2, maxLength: 35, pattern: "^(default|[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)$" }),
  searchFreshness: t.UnionEnum(["anytime", "day", "week", "month", "year"]),
  searchSafeSearch: t.Union([t.Literal(0), t.Literal(1), t.Literal(2)]),
  externalContent: t.UnionEnum(EXTERNAL_CONTENT),
  /** What to do with a picture carrying each self-label. */
  sensitivePictures: closed(pictureChoices),
};

export const PreferencesBody = closed(fields);
const optional = <F extends Record<string, Parameters<typeof t.Optional>[0]>>(all: F) =>
  Object.fromEntries(Object.entries(all).map(([key, schema]) => [key, t.Optional(schema)])) as {
    [K in keyof F]: ReturnType<typeof t.Optional<F[K]>>;
  };
/** A partial edit; for pictures, only the labels it names change. */
export const PreferencesEditBody = closed({
  ...optional(fields),
  sensitivePictures: t.Optional(closed(optional(pictureChoices))),
});
export const PreferencesRefused = {
  401: Problem(401, ["no_session", "session_ended"]),
  403: Problem(403, ["untrusted_origin", "forbidden", "scope_missing"]),
  503: Problem(503, ["authorization_unavailable", "pds_unreachable"]),
} as const;
export const PreferencesFailed = Problem(502, ["failed"]);
export const BadBody = Problem(400, ["invalid_request"]);
export const PreferencesConflict = Problem(409, ["conflict"]);
