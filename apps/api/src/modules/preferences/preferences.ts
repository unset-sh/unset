// Changing the member's preferences (the record is in shared/records/preferences.ts): an edit is written over what is stored,
// keeping the fields other apps own.
import { fromJson, sh } from "@unset-sh/lexicons";
import {
  PICTURE_CHOICES,
  PICTURE_LABELS,
  type Preferences,
  PREFERENCES_COLLECTION,
  readPreferences,
  type SensitivePictures,
} from "../../shared/records/preferences.ts";
import type { Did } from "../../shared/identity/index.ts";
import { changeRecord, failureOf, fieldsOf, type PrivateRecordStore } from "./private-record.ts";

const lexicon = sh.unset.actor.preferences;

/** An edit: the fields it sets, and for pictures only the labels it sets, so the others stay as stored. */
export type PreferencesEdit = Partial<Omit<Preferences, "sensitivePictures">> & {
  readonly sensitivePictures?: Partial<SensitivePictures>;
};

/**
 * The record to write over `existing`: the edit applied and nothing else, so a choice the member never made stays absent
 * and follows the lexicon's default. Other fields (theme, muted words) are kept.
 */
export function withPreferences(edit: PreferencesEdit, existing: unknown, now: string): Record<string, unknown> {
  const kept = fieldsOf(existing);
  const { sensitivePictures, ...fields } = edit;
  return {
    ...kept,
    ...fields,
    ...(sensitivePictures === undefined
      ? {}
      : { sensitivePictures: { ...readablePictures(kept.sensitivePictures), ...sensitivePictures } }),
    $type: PREFERENCES_COLLECTION,
    updatedAt: now,
  };
}

/** The stored picture choices less those no reader understands, which would make the record invalid. */
const readablePictures = (stored: unknown) =>
  Object.fromEntries(
    Object.entries(fieldsOf(stored)).filter(
      ([label, choice]) =>
        !(PICTURE_LABELS as readonly string[]).includes(label) ||
        (PICTURE_CHOICES as readonly unknown[]).includes(choice),
    ),
  );

/** The caller's preferences, read and changed in their private space. */
export function createPreferences(store: PrivateRecordStore, now: () => string) {
  return {
    async get(did: Did) {
      const loaded = await store.load(did);
      return loaded.ok
        ? { ok: true as const, preferences: readPreferences(loaded.value) }
        : { ok: false as const, reason: failureOf(loaded.failure) };
    },
    async edit(did: Did, edit: PreferencesEdit) {
      const keys = Object.keys(edit) as (keyof PreferencesEdit)[];
      const changed = await changeRecord(store, did, {
        over: (existing) => merged(edit, existing, now()),
        touches: (existing) => keys.map((key) => fieldsOf(existing)[key] ?? null),
      });
      return changed.ok
        ? { ok: true as const, preferences: readPreferences(changed.record) }
        : { ok: false as const, reason: changed.reason };
    },
  };
}

/** `edit` over `existing`, or "invalid" when the outcome breaks the lexicon in a field the edit sets. */
function merged(edit: PreferencesEdit, existing: unknown, now: string) {
  const record = withPreferences(edit, existing, now);
  const { searchEnabledEngines: enabled, searchDisabledEngines: disabled } = { ...readPreferences(existing), ...edit };
  if (enabled.some((name) => disabled.includes(name))) return "invalid";
  if (Object.keys(edit).some((key) => !valid(key, record[key]))) return "invalid";
  const engines = readPreferences(existing);
  return Object.fromEntries(
    Object.entries(record).flatMap(([key, value]) => {
      if (key in edit || valid(key, value)) return [[key, value]];
      // One name no reader understands does not switch the other engines back on.
      return key === "searchEnabledEngines" || key === "searchDisabledEngines" ? [[key, engines[key]]] : [];
    }),
  );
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
