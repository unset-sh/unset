// The member's choices every app acting for them should honour: sh.unset.actor.preferences/self in their private space
// (packages/lexicons/lexicons/sh/unset/actor/preferences.json), read with the lexicon's defaults so a missing record means the same to
// every app.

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
  readonly externalContent: (typeof EXTERNAL_CONTENT)[number];
  readonly sensitivePictures: SensitivePictures;
};

/** What apps do with a picture carrying each self-label: show it, blur it behind a button, or leave it out. */
export const PICTURE_CHOICES = ["show", "blur", "hide"] as const;
export const PICTURE_LABELS = ["nudity", "sexual", "porn", "graphicMedia"] as const;
export type SensitivePictures = { readonly [L in (typeof PICTURE_LABELS)[number]]: (typeof PICTURE_CHOICES)[number] };

/** An edit: the fields it sets, and for pictures only the labels it sets, so the others stay as stored. */
export type PreferencesEdit = Partial<Omit<Preferences, "sensitivePictures">> & {
  readonly sensitivePictures?: Partial<SensitivePictures>;
};

/** Whether content served by another site loads for the member: never, on their click each time, or always. */
export const EXTERNAL_CONTENT = ["never", "click", "always"] as const;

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
    externalContent: oneOf(field(stored, "externalContent"), EXTERNAL_CONTENT, "click"),
    sensitivePictures: readSensitivePictures(field(stored, "sensitivePictures")),
  };
}

function readSensitivePictures(stored: unknown): SensitivePictures {
  const choice = (label: (typeof PICTURE_LABELS)[number]) => oneOf(field(stored, label), PICTURE_CHOICES, "blur");
  return {
    nudity: choice("nudity"),
    sexual: choice("sexual"),
    porn: choice("porn"),
    graphicMedia: choice("graphicMedia"),
  };
}

/**
 * The record to write over `existing`: the edit applied, every field written out, other fields (theme, muted words)
 * kept.
 */
export function withPreferences(edit: PreferencesEdit, existing: unknown, now: string) {
  const kept = typeof existing === "object" && existing !== null && !Array.isArray(existing) ? existing : {};
  const read = readPreferences(existing);
  return {
    ...kept,
    ...read,
    ...edit,
    sensitivePictures: { ...read.sensitivePictures, ...edit.sensitivePictures },
    $type: PREFERENCES_COLLECTION,
    updatedAt: now,
  };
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
    async edit(did: Did, edit: PreferencesEdit) {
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
 * Whether one field holds what the lexicon says. Edited fields must; a kept field that does not (another app's bad
 * `theme`) is dropped so it never blocks an edit.
 */
function valid(key: string, value: unknown): boolean {
  try {
    return lexicon.$safeParse(fromJson({ $type: PREFERENCES_COLLECTION, [key]: value })).success;
  } catch {
    return false;
  }
}

/**
 * `preferences` with each edit under the member's graph lock, so two edits never merge over a stale read. A change to
 * publicFollows or publicFriends then publishes or clears the public copies; copies it could not clear answer
 * pds_unreachable, or session_ended / scope_missing when the sign-in stopped it.
 */
export function lockedPreferences(
  preferences: ReturnType<typeof createPreferences>,
  serialize: <T>(did: Did, fn: () => Promise<T>) => Promise<T>,
  publish: (did: Did) => Promise<{ readonly ok: true } | { readonly ok: false; readonly failure: string }>,
  ahead: (did: Did) => Promise<() => Promise<void>>,
): ReturnType<typeof createPreferences> {
  return {
    ...preferences,
    async edit(did, edit) {
      const publishes = edit.publicFollows !== undefined || edit.publicFriends !== undefined;
      // Asked for before the save, so copies that should go do so without the member when this is cut off. The ports log
      // their own failures.
      // ast-grep-ignore: no-silent-catch
      const finished = publishes ? await ahead(did).catch(() => undefined) : undefined;
      const edited = await serialize(did, () => preferences.edit(did, edit)).catch(() => ({
        ok: false as const,
        reason: "failed" as const,
      }));
      if (!edited.ok || !publishes) return edited;
      const published = await publish(did);
      if (published.ok) {
        // ast-grep-ignore: no-silent-catch
        await finished?.().catch(() => undefined);
        return edited;
      }
      const { failure } = published;
      return {
        ok: false,
        reason: failure === "session_ended" || failure === "scope_missing" ? failure : "pds_unreachable",
      };
    },
  };
}
