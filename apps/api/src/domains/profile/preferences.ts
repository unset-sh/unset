// Changing the member's preferences (the record is in shared/records/preferences.ts): an edit is written over what is stored,
// keeping the fields other apps own.
import { fromJson, sh } from "@unset-sh/lexicons";
import {
  type Preferences,
  PREFERENCES_COLLECTION,
  readPreferences,
  type SensitivePictures,
} from "../../shared/records/preferences.ts";
import type { StoreFailure } from "../../shared/store-failure.ts";
import type { Did } from "../../shared/identity/index.ts";

const lexicon = sh.unset.actor.preferences;

/** An edit: the fields it sets, and for pictures only the labels it sets, so the others stay as stored. */
export type PreferencesEdit = Partial<Omit<Preferences, "sensitivePictures">> & {
  readonly sensitivePictures?: Partial<SensitivePictures>;
};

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
