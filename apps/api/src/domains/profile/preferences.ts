// The member's choices every app acting for them should honour: sh.unset.actor.preferences/self in their private space
// (lexicons/sh/unset/actor/preferences.json). Read with the lexicon's defaults, so a missing record or field means the
// same to every app: anyone may send a friend request, the follower count is the member's
// alone, follows and friendships stay private, and
// another site's frame in a card loads only on a click.

import { fromJson, sh } from "@unset-sh/lexicons";
import type { Did } from "../identity/index.ts";
import type { StoreFailure } from "./store.ts";

const lexicon = sh.unset.actor.preferences;
export const PREFERENCES_COLLECTION = lexicon.$nsid;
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
  readonly embeds: (typeof EMBEDS)[number];
  readonly searchPictures: (typeof SEARCH_PICTURES)[number];
};

/** When another site's frame in a card loads for the member: at once, on their click, or never. */
export const EMBEDS = ["always", "click", "never"] as const;

/** Whether search results' pictures load straight from the sites that host them: never, on request, or always. */
export const SEARCH_PICTURES = ["never", "click", "always"] as const;

const field = (stored: unknown, key: string): unknown =>
  typeof stored === "object" && stored !== null && !Array.isArray(stored)
    ? (stored as Record<string, unknown>)[key]
    : undefined;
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

/** The preferences a stored record (or null, for none) holds, as the lexicon reads it. */
export function readPreferences(stored: unknown): Preferences {
  const friendRequests = field(stored, "friendRequests");
  const language = field(stored, "searchLanguage");
  const safeSearch = field(stored, "searchSafeSearch");
  const searchDisabledEngines = engineNames(field(stored, "searchDisabledEngines"));
  return {
    // Absent means anyone; a value this version does not know means nobody.
    friendRequests:
      friendRequests === undefined ? "anyone" : oneOf(friendRequests, ["anyone", "followers", "nobody"], "nobody"),
    followerCount: oneOf(field(stored, "followerCount"), AUDIENCES, "only-me"),
    publicFollows: field(stored, "publicFollows") === true,
    publicFriends: field(stored, "publicFriends") === true,
    searchCategory: oneOf(
      field(stored, "searchCategory"),
      ["web", "images", "videos", "news", "map", "music", "it", "science", "files", "social media", "other"],
      "web",
    ),
    searchDisabledEngines,
    searchEnabledEngines: engineNames(field(stored, "searchEnabledEngines")).filter(
      (name) => !searchDisabledEngines.includes(name),
    ),
    searchLanguage:
      typeof language === "string" &&
      language.length <= 35 &&
      /^(default|[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)$/.test(language)
        ? language
        : "default",
    searchFreshness: oneOf(field(stored, "searchFreshness"), ["anytime", "day", "week", "month", "year"], "anytime"),
    // Old records use Moderate; malformed present values fail toward Strict, never weaker filtering.
    searchSafeSearch:
      safeSearch === undefined ? 1 : safeSearch === 0 || safeSearch === 1 || safeSearch === 2 ? safeSearch : 2,
    embeds: oneOf(field(stored, "embeds"), EMBEDS, "click"),
    searchPictures: oneOf(field(stored, "searchPictures"), SEARCH_PICTURES, "never"),
  };
}

/** The record to write over `existing`: the edit applied, every field written out, other fields (theme, muted words) kept. */
export function withPreferences(edit: Partial<Preferences>, existing: unknown, now: string) {
  const kept = typeof existing === "object" && existing !== null && !Array.isArray(existing) ? existing : {};
  return { ...kept, ...readPreferences(existing), ...edit, $type: PREFERENCES_COLLECTION, updatedAt: now };
}

type Store = {
  load(did: Did): Promise<{ ok: true; value: unknown } | { ok: false; failure: StoreFailure }>;
  save(
    did: Did,
    record: Readonly<Record<string, unknown>>,
  ): Promise<{ ok: true } | { ok: false; failure: StoreFailure }>;
};
type Failure = "session_ended" | "scope_missing" | "pds_unreachable" | "failed";
const failureOf = (failure: StoreFailure): Failure =>
  failure === "session_ended" || failure === "scope_missing" || failure === "pds_unreachable" ? failure : "failed";

/** The caller's preferences, read and changed in their private space. */
export function createPreferences(store: Store, now: () => string) {
  return {
    async get(did: Did) {
      const loaded = await store.load(did);
      return loaded.ok
        ? { ok: true as const, preferences: readPreferences(loaded.value) }
        : { ok: false as const, reason: failureOf(loaded.failure) };
    },
    async edit(did: Did, edit: Partial<Preferences>) {
      const loaded = await store.load(did);
      if (!loaded.ok) return { ok: false as const, reason: failureOf(loaded.failure) };
      const merged = withPreferences(edit, loaded.value, now());
      if (
        merged.searchEnabledEngines.some((name) => merged.searchDisabledEngines.includes(name)) ||
        Object.keys(edit).some((key) => !valid(key, merged[key as keyof Preferences]))
      )
        return { ok: false as const, reason: "invalid_request" as const };
      const record = Object.fromEntries(
        Object.entries(merged).filter(([key, value]) => key in edit || valid(key, value)),
      ) as typeof merged;
      const saved = await store.save(did, record);
      return saved.ok
        ? { ok: true as const, preferences: readPreferences(record) }
        : { ok: false as const, reason: failureOf(saved.failure) };
    },
  };
}

/**
 * Whether one field holds what the lexicon says (the generated validator). Edited fields must; a kept field that does
 * not (another app's bad `theme`) is dropped, so it never blocks an edit. Fields the lexicon does not define pass.
 */
function valid(key: string, value: unknown): boolean {
  try {
    return lexicon.$safeParse(fromJson({ $type: PREFERENCES_COLLECTION, [key]: value })).success;
  } catch {
    return false;
  }
}

/**
 * `preferences` with each edit under the member's graph lock, so two edits never merge over each other's stale read.
 * A change to publicFollows or publicFriends then publishes or clears the public copies (graph `publish`, which takes
 * the lock itself); copies it could not clear answer pds_unreachable, so the member is not told they are gone, or
 * session_ended / scope_missing when the member's sign-in is what stopped it.
 */
export function lockedPreferences(
  preferences: ReturnType<typeof createPreferences>,
  serialize: <T>(did: Did, fn: () => Promise<T>) => Promise<T>,
  publish: (did: Did) => Promise<{ readonly ok: true } | { readonly ok: false; readonly failure: string }>,
): ReturnType<typeof createPreferences> {
  return {
    ...preferences,
    async edit(did, edit) {
      const edited = await serialize(did, () => preferences.edit(did, edit)).catch(() => ({
        ok: false as const,
        reason: "failed" as const,
      }));
      if (!edited.ok || (edit.publicFollows === undefined && edit.publicFriends === undefined)) return edited;
      const published = await publish(did);
      if (published.ok) return edited;
      const { failure } = published;
      return {
        ok: false,
        reason: failure === "session_ended" || failure === "scope_missing" ? failure : "pds_unreachable",
      };
    },
  };
}
