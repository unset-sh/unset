// The member's choices every app acting for them should honour: sh.unset.preferences/self in their private space
// (packages/lexicons/lexicons/sh/unset/preferences.json), read with the lexicon's defaults so a missing record means the
// same to every app. Its notifications section is read in modules/preferences/notification-settings.

import { sh } from "@unset-sh/lexicons";

export const PREFERENCES_COLLECTION = sh.unset.preferences.$nsid;
export const PREFERENCES_KEY = "self";

/** The audiences a member chooses among: everyone, followers, friends, the people they chose, or only themselves. */
export const AUDIENCES = ["public", "followers", "friends", "chosen", "only-me"] as const;
export type Audience = (typeof AUDIENCES)[number];

export type Preferences = {
  readonly friendRequests: "anyone" | "followers" | "nobody";
  readonly followerCount: Audience;
  readonly publicFollows: boolean;
  readonly publicFriends: boolean;
  readonly searchCategory:
    "web" | "images" | "videos" | "news" | "map" | "music" | "it" | "science" | "files" | "social media" | "other";
  readonly searchEnabledEngines: string[];
  readonly searchDisabledEngines: string[];
  readonly searchLanguage: string;
  readonly searchFreshness: "anytime" | "day" | "week" | "month" | "year";
  readonly searchSafeSearch: 0 | 1 | 2;
  readonly externalContent: (typeof EXTERNAL_CONTENT)[number];
  readonly sensitivePictures: SensitivePictures;
};

/** What apps do with a picture carrying each self-label: show it, blur it behind a button, or leave it out. */
export const PICTURE_CHOICES = ["show", "blur", "hide"] as const;
export const PICTURE_LABELS = ["nudity", "sexual", "porn", "graphicMedia"] as const;
export type SensitivePictures = { readonly [L in (typeof PICTURE_LABELS)[number]]: (typeof PICTURE_CHOICES)[number] };

/** Whether content served by another site loads for the member: never, on their click each time, or always. */
export const EXTERNAL_CONTENT = ["never", "click", "always"] as const;

/** Where the record keeps each preference: its section, and its name there. */
export const PLACES = {
  friendRequests: ["privacy", "friendRequests"],
  followerCount: ["privacy", "followerCount"],
  publicFollows: ["privacy", "publicFollows"],
  publicFriends: ["privacy", "publicFriends"],
  externalContent: ["content", "externalContent"],
  sensitivePictures: ["content", "sensitivePictures"],
  searchCategory: ["search", "category"],
  searchLanguage: ["search", "language"],
  searchFreshness: ["search", "freshness"],
  searchSafeSearch: ["search", "safeSearch"],
  searchEnabledEngines: ["search", "enabledEngines"],
  searchDisabledEngines: ["search", "disabledEngines"],
} as const satisfies Record<keyof Preferences, readonly [section: string, name: string]>;

/**
 * What the record itself says for one preference: undefined when the member never chose, and null, which no preference
 * is, when the record or the section is not an object, so that what cannot be read is not taken for no choice.
 */
export const storedChoice = (stored: unknown, key: keyof Preferences): unknown => {
  const [section, name] = PLACES[key];
  return field(field(stored ?? undefined, section), name);
};

/** `key` of an object; undefined of nothing, and null of anything else. */
const field = (stored: unknown, key: string): unknown => {
  if (stored === undefined) return undefined;
  return typeof stored === "object" && stored !== null && !Array.isArray(stored)
    ? (stored as Record<string, unknown>)[key]
    : null;
};
const oneOf = <T extends string>(value: unknown, known: readonly T[], otherwise: T): T =>
  typeof value === "string" && (known as readonly string[]).includes(value) ? (value as T) : otherwise;

/** Retain valid canonical source names from older records; duplicate overrides have no added meaning. */
const engineNames = (value: unknown): string[] =>
  Array.isArray(value)
    ? [
        ...new Set(
          value.filter(
            (name: unknown): name is string =>
              typeof name === "string" &&
              name.length > 0 &&
              Buffer.byteLength(name) <= 100 &&
              name === name.trim() &&
              ![...name].some((char) => char === "," || char.charCodeAt(0) <= 31 || char.charCodeAt(0) === 127),
          ),
        ),
      ].slice(0, 500)
    : [];

/**
 * The preferences a stored record (or null, for none) holds, as the lexicon reads it. What is not of its kind, a text
 * where a choice for each label belongs for one, reads as the strictest choice: a default could let in or show what the
 * member had refused.
 */
export function readPreferences(stored: unknown): Preferences {
  const at = (key: keyof Preferences) => storedChoice(stored, key);
  const friendRequests = at("friendRequests");
  const language = at("searchLanguage");
  const safeSearch = at("searchSafeSearch");
  const searchDisabledEngines = engineNames(at("searchDisabledEngines"));
  return {
    // Absent means anyone; a value this version does not know means nobody.
    friendRequests:
      friendRequests === undefined ? "anyone" : oneOf(friendRequests, ["anyone", "followers", "nobody"], "nobody"),
    followerCount: oneOf(at("followerCount"), AUDIENCES, "only-me"),
    publicFollows: at("publicFollows") === true,
    publicFriends: at("publicFriends") === true,
    searchCategory: oneOf(
      at("searchCategory"),
      ["web", "images", "videos", "news", "map", "music", "it", "science", "files", "social media", "other"],
      "web",
    ),
    searchDisabledEngines,
    searchEnabledEngines: engineNames(at("searchEnabledEngines")).filter(
      (name) => !searchDisabledEngines.includes(name),
    ),
    searchLanguage:
      typeof language === "string" &&
      language.length <= 35 &&
      /^(default|[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)$/.test(language)
        ? language
        : "default",
    searchFreshness: oneOf(at("searchFreshness"), ["anytime", "day", "week", "month", "year"], "anytime"),
    // Old records use Moderate; malformed present values fail toward Strict, never weaker filtering.
    searchSafeSearch:
      safeSearch === undefined ? 1 : safeSearch === 0 || safeSearch === 1 || safeSearch === 2 ? safeSearch : 2,
    externalContent: oneOf(
      at("externalContent"),
      EXTERNAL_CONTENT,
      isWordOrAbsent(at("externalContent")) ? "click" : "never",
    ),
    sensitivePictures: readSensitivePictures(at("sensitivePictures")),
  };
}

/** The lexicon's maxLength, in bytes, for a choice named by a word. */
const MAX_WORD_BYTES = 32;

/** Whether a choice is absent, or a word that a later version may know: the lexicon says what those mean. */
const isWordOrAbsent = (value: unknown): boolean =>
  value === undefined || (typeof value === "string" && Buffer.byteLength(value) <= MAX_WORD_BYTES);

function readSensitivePictures(stored: unknown): SensitivePictures {
  const choice = (label: (typeof PICTURE_LABELS)[number]) => {
    const value = field(stored, label);
    return oneOf(value, PICTURE_CHOICES, isWordOrAbsent(value) ? "blur" : "hide");
  };
  return {
    nudity: choice("nudity"),
    sexual: choice("sexual"),
    porn: choice("porn"),
    graphicMedia: choice("graphicMedia"),
  };
}
