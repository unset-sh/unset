// Changing the member's preferences (the record is in shared/records/preferences.ts): an edit is written over what is stored,
// keeping every other section and the fields other apps own.
import { isBusy } from "../../shared/busy.ts";
import { fromJson, sh } from "@unset-sh/lexicons";
import {
  PICTURE_CHOICES,
  PICTURE_LABELS,
  PLACES,
  type Preferences,
  PREFERENCES_COLLECTION,
  readPreferences,
  type SensitivePictures,
  storedChoice,
} from "../../shared/records/preferences.ts";
import type { Did } from "../../shared/identity/index.ts";
import { changeRecord, failureOf, fieldsOf, type PrivateRecordStore } from "./private-record.ts";

const lexicon = sh.unset.preferences;

type Key = keyof Preferences;
const isKey = (key: string): key is Key => Object.hasOwn(PLACES, key);

/** Some preferences; for pictures, some of the labels. */
export type SomePreferences = Partial<Omit<Preferences, "sensitivePictures">> & {
  readonly sensitivePictures?: Partial<SensitivePictures>;
};

/**
 * An edit: the preferences it sets, and for pictures only the labels it sets, so the others stay as stored. `reset`
 * takes the member's own choice away, so the default applies again. `was` is what the member was shown for those: a
 * choice made since then stays, and the edit is a conflict.
 */
export type PreferencesEdit = SomePreferences & {
  readonly reset?: readonly Key[];
  readonly was?: SomePreferences;
};

const keysOf = (some: SomePreferences): Key[] => Object.keys(some).filter(isKey);

/**
 * The record to write over `existing`: the edit applied and nothing else, so a choice the member never made stays absent
 * and follows the lexicon's default. A kept field that the lexicon refuses (another app's bad `theme`) is
 * dropped or kept as it is read, so it never blocks an edit; so is a section that is not one. The notifications section
 * and the muted words stay as they were written: dropping them would show what is hidden.
 */
export function withPreferences(edit: PreferencesEdit, existing: unknown, now: string): Record<string, unknown> {
  const record: Record<string, unknown> = { ...fieldsOf(existing), $type: PREFERENCES_COLLECTION, updatedAt: now };
  for (const section of ["appearance", ...new Set(Object.values(PLACES).map(([name]) => name))]) {
    const kept = storedFields(existing, section).flatMap(([name, value]) => {
      if (name === "mutedWords" || valid(section, name, value)) return [[name, value] as const];
      const readable = readableOf(section, name, existing);
      return readable === undefined ? [] : [[name, readable] as const];
    });
    const fields = new Map<string, unknown>(kept);
    for (const key of edit.reset ?? []) if (PLACES[key][0] === section) fields.delete(PLACES[key][1]);
    for (const key of keysOf(edit)) {
      if (PLACES[key][0] !== section) continue;
      const name = PLACES[key][1];
      fields.set(
        name,
        key === "sensitivePictures" ? { ...readablePictures(fields.get(name)), ...edit[key] } : edit[key],
      );
    }
    if (fields.size > 0) record[section] = Object.fromEntries(fields);
    else delete record[section];
  }
  return record;
}

/** The fields `existing` holds in `section`. One that is no object holds each choice that is not read as the default. */
function storedFields(existing: unknown, section: string): [name: string, value: unknown][] {
  const names = Object.keys(PLACES)
    .filter(isKey)
    .filter((key) => PLACES[key][0] === section);
  if (!names.some((key) => storedChoice(existing, key) === null))
    return Object.entries(fieldsOf(fieldsOf(existing)[section]));
  const [read, byDefault] = [readPreferences(existing), readPreferences(null)];
  const stored = fieldsOf(fieldsOf(existing)[section]);
  return [
    ...Object.entries(stored),
    ...names
      .filter((key) => !Object.hasOwn(stored, PLACES[key][1]) && !Bun.deepEquals(read[key], byDefault[key]))
      .map((key): [string, unknown] => [PLACES[key][1], read[key]]),
  ];
}

/**
 * What to keep of a stored field the lexicon refuses: what it is read as, so that dropping it never weakens a choice nor
 * switches engines back on. Undefined for a field this version does not read.
 */
function readableOf(section: string, name: string, existing: unknown): unknown {
  const key = Object.keys(PLACES)
    .filter(isKey)
    .find((known) => PLACES[known][0] === section && PLACES[known][1] === name);
  if (key === "sensitivePictures") return readablePictures(storedChoice(existing, key));
  return key === undefined ? undefined : readPreferences(existing)[key];
}

/**
 * The stored picture choices as the lexicon takes them: a word no reader knows is left out, which reads the same, and
 * what is no word is kept as it is read.
 */
function readablePictures(stored: unknown): Record<string, unknown> {
  const read = readPreferences({ content: { sensitivePictures: stored } }).sensitivePictures;
  if (stored !== undefined && fieldsOf(stored) !== stored) return read;
  return Object.fromEntries(
    Object.entries(fieldsOf(stored)).flatMap(([label, choice]) => {
      const known = PICTURE_LABELS.find((name) => name === label);
      if (known === undefined || (PICTURE_CHOICES as readonly unknown[]).includes(choice)) return [[label, choice]];
      return typeof choice === "string" ? [] : [[label, read[known]]];
    }),
  );
}

/** The caller's preferences, read and changed in their private space. `serialize`: one change to the record at a time. */
export function createPreferences(
  store: PrivateRecordStore,
  serialize: <T>(did: Did, work: () => Promise<T>) => Promise<T>,
  now: () => string,
) {
  return {
    async get(did: Did) {
      const loaded = await store.load(did);
      return loaded.ok
        ? { ok: true as const, preferences: readPreferences(loaded.value) }
        : { ok: false as const, reason: failureOf(loaded.failure) };
    },
    async edit(did: Did, edit: PreferencesEdit) {
      const change = {
        over: (existing: unknown) => merged(edit, existing, now()),
        touches: (existing: unknown) => touched(edit, existing),
      };
      // Only a turn that could not be had throws, and then nothing was written. One that did not come in time is `busy`,
      // which the server around the routes answers.
      const changed = await serialize(did, () => changeRecord(store, did, change)).catch((error: unknown) => {
        if (isBusy(error)) throw error;
        return { ok: false as const, reason: "failed" as const };
      });
      return changed.ok
        ? { ok: true as const, preferences: readPreferences(changed.record) }
        : { ok: false as const, reason: changed.reason };
    },
  };
}

/** What the record says of each choice `edit` makes, picture labels one by one. */
const touched = (edit: PreferencesEdit, existing: unknown): unknown[] =>
  [...keysOf(edit), ...(edit.reset ?? [])].map((key) => {
    const stored = storedChoice(existing, key);
    const labels = key === "sensitivePictures" ? edit[key] : undefined;
    return (
      (labels === undefined ? stored : Object.keys(labels).map((label) => fieldsOf(stored)[label] ?? null)) ?? null
    );
  });

/** What `edit` asks for, the default for what it resets. */
const asked = ({ reset = [], was: _was, ...set }: PreferencesEdit): SomePreferences => ({
  ...Object.fromEntries(Object.entries(readPreferences(null)).filter(([key]) => reset.some((name) => name === key))),
  ...set,
});

/** Whether a choice `edit` makes is no longer what the member was shown, nor already what they ask for. */
function isStale({ was, ...edit }: PreferencesEdit, existing: unknown): boolean {
  if (was === undefined) return false;
  const now = flat(readPreferences(existing));
  const shown = flat(was);
  return [...flat(asked(edit))].some(
    ([name, value]) => shown.has(name) && now.get(name) !== shown.get(name) && now.get(name) !== value,
  );
}

/** Each choice by its name, as text to compare; a picture label is a choice of its own. */
const flat = ({ sensitivePictures = {}, ...others }: SomePreferences): Map<string, string> =>
  new Map(
    [...Object.entries(others), ...Object.entries(sensitivePictures)].map(([name, choice]) => [
      name,
      JSON.stringify(choice),
    ]),
  );

/**
 * `edit` over `existing`, or why not: "invalid" when it both sets and resets a choice, or when the outcome breaks the
 * lexicon in a field the edit sets.
 */
function merged(edit: PreferencesEdit, existing: unknown, now: string) {
  if (keysOf(edit).some((key) => edit.reset?.includes(key))) return "invalid";
  if (isStale(edit, existing)) return "conflict";
  const record = withPreferences(edit, existing, now);
  const { searchEnabledEngines: enabled, searchDisabledEngines: disabled } = {
    ...readPreferences(existing),
    ...asked(edit),
  };
  if (enabled.some((name) => disabled.includes(name))) return "invalid";
  const isValid = keysOf(edit).every((key) => {
    const [section, name] = PLACES[key];
    return valid(section, name, storedChoice(record, key));
  });
  return isValid ? record : "invalid";
}

/** Whether one field of a section holds what the lexicon says; one it does not name always does. */
function valid(section: string, name: string, value: unknown): boolean {
  try {
    return lexicon.$safeParse(fromJson({ $type: PREFERENCES_COLLECTION, [section]: { [name]: value } })).success;
  } catch {
    return false;
  }
}

/**
 * `preferences`, where a change to publicFollows or publicFriends then publishes or clears the public copies. Such a
 * change is saved by `inTurn`, which takes the member's graph lock around the record's own: whoever publishes holds that
 * lock from reading the preference to the last copy, so nothing is made public by a preference this save has replaced.
 * `publish` takes the lock itself and reads the record again, so it comes after that turn: the last of two saves
 * decides. Copies it could not clear answer pds_unreachable, or session_ended / scope_missing when the
 * sign-in stopped it.
 */
export function publishedPreferences(
  preferences: ReturnType<typeof createPreferences>,
  inTurn: Pick<ReturnType<typeof createPreferences>, "edit">,
  publish: (did: Did) => Promise<{ readonly ok: true } | { readonly ok: false; readonly failure: string }>,
  ahead: (did: Did) => Promise<() => Promise<void>>,
): ReturnType<typeof createPreferences> {
  return {
    ...preferences,
    async edit(did, edit) {
      const publishes = [...keysOf(edit), ...(edit.reset ?? [])].some(
        (key) => key === "publicFollows" || key === "publicFriends",
      );
      // Asked for before the save, so copies that should go do so without the member when this is cut off. The ports log
      // their own failures.
      // ast-grep-ignore: no-silent-catch
      const finished = publishes ? await ahead(did).catch(() => undefined) : undefined;
      const edited = await (publishes ? inTurn : preferences).edit(did, edit);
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
