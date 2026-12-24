// The preferences routes' request and response schemas (packages/lexicons/lexicons/sh/unset/preferences.json).
import { t } from "elysia";
import { AUDIENCES, EXTERNAL_CONTENT, PICTURE_CHOICES } from "../../shared/records/preferences.ts";
import { Problem } from "../../shared/http/problem.ts";
import { closed } from "../../shared/http/schema.ts";

/**
 * Two lists of 500 names, up to 100 characters each, as asked and as shown (`was`). JSON may encode one supplementary
 * Unicode character as two six-byte escapes: 2,400,000 bytes for names, plus array syntax and the other bounded fields.
 * Keep this exception local to PATCH /me/preferences; ordinary routes retain the server's 32 KiB cap.
 */
export const MAX_PREFERENCES_BODY_BYTES = 2560 * 1024;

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
// By `fields`, not by the record's own type: web's copy of this contract holds no path into the API.
const NAMES = Object.keys(fields) as [keyof typeof fields, ...(keyof typeof fields)[]];
/** Some of the preferences; for pictures, some of the labels. */
const some = { ...optional(fields), sensitivePictures: t.Optional(closed(optional(pictureChoices))) };
/** A partial edit: what it sets, what it `reset`s to the default, and what the page showed for those (`was`). */
export const PreferencesEditBody = closed({
  ...some,
  reset: t.Optional(t.Array(t.UnionEnum(NAMES), { maxItems: NAMES.length, uniqueItems: true })),
  was: t.Optional(closed(some)),
});
export const PreferencesRefused = {
  401: Problem(401, ["no_session", "session_ended"]),
  403: Problem(403, ["untrusted_origin", "forbidden", "scope_missing"]),
  503: Problem(503, ["authorization_unavailable", "pds_unreachable"]),
} as const;
/** `busy`: serve.ts holds only so many large edits at once. */
export const PreferencesNotNow = Problem(503, ["authorization_unavailable", "pds_unreachable", "busy"]);
export const PreferencesFailed = Problem(502, ["failed"]);
export const BadBody = Problem(400, ["invalid_request"]);
export const PreferencesConflict = Problem(409, ["conflict"]);
