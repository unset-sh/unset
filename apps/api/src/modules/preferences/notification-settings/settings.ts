// Which senders a member wants shown and counted on the badge: the notifications section of
// sh.unset.preferences/self in their private space (packages/lexicons/lexicons/sh/unset/preferences.json). The inbox lists and counts by the choices as last
// read (ChoicesStore), never by asking the member's server for each notice. A read that fails, or finds choices
// that are not of their kind, changes nothing: what was last read stands. With nothing read yet, or not since the record
// may have changed, what the member hides is not known, and their notices wait unlisted.
import { fromJson, sh } from "@unset-sh/lexicons";
import { inOwnTime, untilChangeEnds } from "../../../shared/change-time.ts";
import type { Did } from "../../../shared/identity/index.ts";
import { isCommunityReason, type Notification, SECURITY_REASONS } from "../../../shared/notifications.ts";
import { PREFERENCES_COLLECTION } from "../../../shared/records/preferences.ts";
import type { ChoicesStore, Change, Choice, HeldChoices, Member, Settings, Source } from "./contracts.ts";
import { changeRecord, failureOf, fieldsOf, type PrivateRecordStore, type ReadFailure } from "../private-record.ts";

/** Sign-in and Messages key alerts: always shown and counted (Alex, 2026-12-10). */
export const LOCKED: Source = "security";

export const DEFAULT_CHOICE: Choice = { show: true, badge: true };

const PLUGIN = /^plugin:[a-z][a-z0-9-]{1,39}$/;
const COMMUNITY = /^community:did:plc:[a-z2-7]{24}$/;
const MAX_SOURCES = 500;

/** A sender a member may change: people or a plugin. Security, and anything else, is null. */
export function parseSource(raw: unknown): Exclude<Source, "security"> | null {
  if (raw === "people" || raw === "communities") return raw;
  if (typeof raw !== "string") return null;
  if (COMMUNITY.test(raw)) return raw as `community:${Did}`;
  return PLUGIN.test(raw) ? (raw as `plugin:${string}`) : null;
}

export const pluginSource = (name: string): `plugin:${string}` => `plugin:${name}`;

export const communitySource = (group: Did): `community:${Did}` => `community:${group}`;

/** Who sent a notification. */
export function sourceOf(notification: Pick<Notification, "reason" | "plugin" | "community">): Source {
  if (SECURITY_REASONS.includes(notification.reason)) return "security";
  if (isCommunityReason(notification.reason))
    return notification.community === undefined ? "communities" : communitySource(notification.community);
  if (notification.reason === "plugin") return pluginSource(notification.plugin ?? "");
  return "people";
}

/** What the member chose for `source`; security is always shown and counted. */
export const choiceFor = (settings: Settings, source: Source): Choice => {
  if (source === LOCKED) return DEFAULT_CHOICE;
  const own = settings.get(source);
  if (own !== undefined) return own;
  return source.startsWith("community:") ? (settings.get("communities") ?? DEFAULT_CHOICE) : DEFAULT_CHOICE;
};

const sectionOf = (stored: unknown) => fieldsOf(fieldsOf(stored)["notifications"]);
const entriesOf = (stored: unknown): readonly unknown[] => {
  const { sources } = sectionOf(stored);
  return Array.isArray(sources) ? sources : [];
};

const sourceIn = (entry: unknown): Source | null => parseSource(fieldsOf(entry)["source"]);

/** What `entries` choose: the first entry for a sender wins. */
function settingsIn(entries: readonly unknown[]): Settings {
  const settings = new Map<Source, Choice>();
  for (const entry of entries) {
    const source = sourceIn(entry);
    if (source === null || settings.has(source)) continue;
    const { show, badge } = fieldsOf(entry);
    settings.set(source, { show: show !== false, badge: badge !== false });
  }
  return settings;
}

/** The settings a stored record (or null) holds, as the lexicon reads it: no more senders than it allows. */
export const readSettings = (stored: unknown): Settings => settingsIn(entriesOf(stored).slice(0, MAX_SOURCES));

const lexicon = sh.unset.preferences;

/** Whether `value` is what `schema` asks for, its limits included. */
function fits(schema: { $safeParse(value: unknown): { success: boolean } }, value: unknown): boolean {
  try {
    return schema.$safeParse(fromJson(value)).success;
  } catch {
    return false;
  }
}

/**
 * Whether the choices in a stored record (or null) can be told: the notifications section is missing, or wholly what the
 * lexicon says. One broken entry, or one too many, may be what hides a sender, so then none of it is taken.
 */
export function isReadable(stored: unknown): boolean {
  if (stored === null || stored === undefined) return true;
  if (fieldsOf(stored) !== stored) return false;
  const { notifications } = fieldsOf(stored);
  return notifications === undefined || fits(lexicon.main, { $type: PREFERENCES_COLLECTION, notifications });
}

/**
 * `stored`, whose choices cannot be told, with what was `last` read, as the member was shown it, and after that the
 * entries for others that are what the lexicon says, as far as the list has room.
 */
function mended(stored: unknown, last: Settings) {
  const others = entriesOf(stored).filter((entry) => {
    const source = sourceIn(entry);
    return (source === null || !last.has(source)) && fits(lexicon.source, entry);
  });
  const sources = [...[...last].map(([source, choice]) => ({ source, ...choice })), ...others].slice(0, MAX_SOURCES);
  return { ...fieldsOf(stored), notifications: { ...sectionOf(stored), sources } };
}

/** The entries of `sources` with `changes` applied, or null when one names a sender the member cannot change. */
function entriesWith(sources: readonly unknown[], changes: readonly Change[]): readonly unknown[] | null {
  const before = settingsIn(sources);
  let after = sources;
  for (const change of changes) {
    const source = parseSource(change.source);
    if (source === null) return null;
    if (change.reset === true) {
      after = after.filter((entry) => sourceIn(entry) !== source);
      continue;
    }
    const applies = choiceFor(before, source);
    const choice = { show: change.show ?? applies.show, badge: change.badge ?? applies.badge };
    // The first entry for a sender is the one that counts.
    const at = after.findIndex((entry) => sourceIn(entry) === source);
    after = at === -1 ? [...after, { source, ...choice }] : after.with(at, { ...fieldsOf(after[at]), ...choice });
  }
  return after;
}

/**
 * The record to write over `existing` with the senders `waiting` to be hidden, and `changes` after them; or null when a
 * change names a sender the member cannot change, or a new one while the list is full.
 * Every entry no change names stays as it was written, and so do the fields this version does not know, since other
 * apps write here too. What a change leaves out stays as it applies now, so a community taken off the badge while all
 * communities are hidden stays hidden. A choice stays the member's own when it equals the default, until it is reset.
 * In a full list no change fails for those who wait: they are left out, and so is one of them who is only shown again.
 * A sender hidden by name is never left out for being hidden with others, since those may be shown again.
 */
export function withChanges(
  existing: unknown,
  changes: readonly Change[],
  now: string,
  waiting: readonly Source[] = [],
) {
  const before = entriesOf(existing);
  const hidden = entriesWith(
    before,
    waiting.map((source) => ({ source, show: false })),
  );
  let sources = hidden && entriesWith(hidden, changes);
  if (sources === null) return null;
  const had = new Set<Source | null>(before.map(sourceIn));
  const changed = new Set<Source | null>(changes.map(({ source }) => parseSource(source)));
  const without = (source: Source) => (sources ?? []).filter((entry) => sourceIn(entry) !== source);
  for (const source of waiting.toReversed()) {
    if (sources.length <= MAX_SOURCES) break;
    if (had.has(source)) continue;
    if (changed.has(source)) {
      const other = without(source);
      const [own, applies] = [choiceFor(settingsIn(sources), source), choiceFor(settingsIn(other), source)];
      if (!own.show || !applies.show || own.badge !== applies.badge) continue;
    }
    sources = without(source);
  }
  if (sources.length > MAX_SOURCES) return null;
  return {
    ...fieldsOf(existing),
    $type: PREFERENCES_COLLECTION,
    notifications: { ...sectionOf(existing), sources },
    updatedAt: now,
  };
}

/** Whether a reset would take away another choice than the one the member was shown. */
const isStale = (settings: Settings, { source, reset, was }: Change): boolean => {
  const own = settings.get(source as Source);
  if (reset !== true || was === undefined || own === undefined) return false;
  return own.show !== was.show || own.badge !== was.badge;
};

const isSame = (one: Settings, other: Settings): boolean =>
  one.size === other.size &&
  [...one].every(([source, { show, badge }]) => {
    const now = other.get(source);
    return now?.show === show && now.badge === badge;
  });

/** `settings` with what was hidden here on top, as the inbox applies them. */
export function applied(settings: Settings | null, muted: readonly Source[]): Settings {
  const now = new Map(settings);
  for (const source of muted) now.set(source, { ...choiceFor(settings ?? new Map(), source), show: false });
  return now;
}

const isHide = ({ show, reset }: Change): boolean => show === false && reset !== true;
const isLift = ({ show, reset }: Change): boolean => show === true || reset === true;
/** What a change says besides hiding its sender. */
const rest = ({ source, badge }: Change): Change[] => (badge === undefined ? [] : [{ source, badge }]);

export type SettingsPorts = {
  readonly store: PrivateRecordStore;
  readonly choices: ChoicesStore;
  /** Runs one member's read, change and write of the record alone, across API processes and its other sections' saves. */
  readonly serialize: <T>(did: Did, work: () => Promise<T>) => Promise<T>;
  /** Asks the member's space host to report changes to their private space. */
  readonly watch: (did: Did) => Promise<void>;
  readonly now: () => string;
};

/** The settings as they apply: `saving` names what is hidden here and not saved yet. */
export type Standing = {
  readonly settings: Settings;
  readonly saving: readonly Source[];
  /** Their server did not answer, or not with choices that can be told, so this is what was last read. */
  readonly old?: true;
};

export type SettingsRead = ({ readonly ok: true } & Standing) | { readonly ok: false; readonly reason: ReadFailure };
export type SettingsSaved =
  | ({ readonly ok: true } & Standing)
  | { readonly ok: false; readonly reason: ReadFailure | "invalid_request" | "full" | "conflict" };

export function createNotificationSettings({ store, choices, serialize, watch, now }: SettingsPorts) {
  // The watch logs its own failures (wiring/notification-settings.ts); without it a change elsewhere is read later.
  const watched = (did: Did) => {
    // ast-grep-ignore: no-silent-catch
    void inOwnTime(() => watch(did)).catch(() => undefined);
  };

  /**
   * Writes `changes`, and with them what was hidden here before. For a save `asked` by a member, its place among the
   * others is when it came and not when its turn did: a hide of its own that a later save ended is not written, and one
   * that came since is not lifted.
   */
  const write = (
    { did, userId }: Member,
    asked: readonly Change[],
    came?: { readonly request: string; readonly hides: number },
  ): Promise<SettingsSaved> =>
    serialize(did, async () => {
      const { settings: last, muted, holds, hides, version } = await choices.of(userId);
      const isEnded = ({ source }: Change) =>
        !holds.some((hold) => hold.source === source && hold.by === came?.request);
      const changes =
        came === undefined
          ? asked
          : asked.flatMap((change) => (isHide(change) && isEnded(change) ? rest(change) : [change]));
      const isOvertaken = (now: Settings, change: Change) =>
        came !== undefined && hides > came.hides && isLift(change) && !choiceFor(now, change.source as Source).show;
      const changed = await changeRecord(store, did, {
        over: (stored) => {
          const isWhole = isReadable(stored);
          if (!isWhole && last === null) return "unreadable";
          const existing = isWhole || last === null ? stored : mended(stored, last);
          const record = withChanges(existing, changes, now(), muted);
          if (record === null) return "invalid";
          const applies = applied(readSettings(existing), muted);
          if (changes.some((change) => isStale(applies, change) || isOvertaken(applies, change))) return "conflict";
          return isWhole && isSame(readSettings(existing), readSettings(record)) ? null : record;
        },
        touches: (existing) => {
          const settings = readSettings(existing);
          return changes.map(({ source }) => settings.get(source as Source) ?? null);
        },
      });
      // Its senders are known ones by now, so what cannot be written is one more than the list holds.
      if (!changed.ok) return changed.reason === "invalid_request" ? { ok: false, reason: "full" } : changed;
      const settings = readSettings(changed.record);
      watched(did);
      // One the full list had no room for waits on.
      const settled = holds.filter(
        ({ source }) => settings.get(source)?.show === false || changes.some((change) => change.source === source),
      );
      await choices.saved(userId, settings, settled, version);
      const { muted: left } = await choices.of(userId);
      return { ok: true, settings: applied(settings, left), saving: left };
    });

  /** Reads the record again and holds what it says, with what was hidden here saved first. */
  const read = async (member: Member, held: HeldChoices): Promise<SettingsRead> => {
    if (held.muted.length > 0) {
      const saved = await write(member, []);
      if (saved.ok) {
        // What still waits is not tried again on each notice.
        if (saved.saving.length > 0) await choices.failed(member.userId);
        return saved;
      }
      await choices.failed(member.userId);
      return { ok: false, reason: refused(saved.reason) };
    }
    const loaded = await store.load(member.did);
    if (!loaded.ok) {
      await choices.failed(member.userId);
      return { ok: false, reason: failureOf(loaded.failure) };
    }
    watched(member.did);
    if (!isReadable(loaded.value)) {
      await choices.failed(member.userId);
      return { ok: false, reason: "pds_unreachable" };
    }
    const settings = readSettings(loaded.value);
    await choices.read(member.userId, settings, held.version);
    return { ok: true, settings, saving: [] };
  };

  /** The reads under way in this process, by user. */
  const reading = new Map<string, Promise<unknown>>();

  /** Asked again here: another notice's read may have ended since this one was found due. */
  const readIfDue = async (member: Member): Promise<void> => {
    const held = await choices.of(member.userId);
    if (held.due) await read(member, held);
  };

  /**
   * Brings what is held up to date when it is due; a failure leaves it as it was. Notices that come together wait for
   * one read. If the record changed during it, what it found is not held, so it is read once more.
   */
  const refresh = async (member: Member): Promise<HeldChoices> => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const held = await choices.of(member.userId);
      if (!held.due) return held;
      let underway = reading.get(member.userId);
      if (underway === undefined) {
        // Another change to their settings that holds the lock too long counts as a server that did not answer.
        // It is everyone's who waits, so it does not end with the change that asked first.
        underway = inOwnTime(() => readIfDue(member))
          .catch(() => choices.failed(member.userId))
          .finally(() => reading.delete(member.userId));
        reading.set(member.userId, underway);
      }
      await untilChangeEnds(underway);
    }
    return await choices.of(member.userId);
  };

  return {
    /** The member's settings, read from their space; as last read while their server does not answer. */
    async get(member: Member): Promise<SettingsRead> {
      const held = await choices.of(member.userId);
      const found = await read(member, held);
      if (found.ok || found.reason !== "pds_unreachable" || held.settings === null) return found;
      return { ok: true, settings: applied(held.settings, held.muted), saving: held.muted, old: true };
    },

    /**
     * Applies the changes over the stored record. A sender to hide is hidden here first, so it stays hidden while the
     * member's server is away and is saved once it answers; every other change waits for that server. A refusal takes
     * back what this call hid, unless another call hid it too. A change to security or an unknown sender is refused.
     */
    async edit(member: Member, changes: readonly Change[]): Promise<SettingsSaved> {
      if (!changes.every(({ source }) => parseSource(source) !== null)) return { ok: false, reason: "invalid_request" };
      const hiding = changes.filter(isHide);
      const hides = [...new Set(hiding.map(({ source }) => source as Source))];
      const request = crypto.randomUUID();
      const came =
        hides.length > 0
          ? await choices.mute(member.userId, hides, request)
          : changes.some(isLift)
            ? (await choices.of(member.userId)).hides
            : 0;
      const saved = await write(member, changes, { request, hides: came });
      if (saved.ok || hides.length === 0) return saved;
      if (saved.reason !== "pds_unreachable") {
        await choices.unmute(member.userId, request);
        return saved;
      }
      await choices.wait(member.userId, request);
      if (hiding.length < changes.length) return saved;
      const held = await choices.of(member.userId);
      return { ok: true, settings: applied(held.settings, held.muted), saving: held.muted, old: true };
    },

    /** Takes a sender's own choice away: a community the member left. */
    forget: (member: Member, source: Source): Promise<SettingsSaved> => write(member, [{ source, reset: true }]),

    /**
     * Whether to store a notification for the member: not one from a sender they hide. One stored while their choices are
     * not known waits unlisted, as the inbox reads the same choices; the store still keeps out who is hidden here.
     */
    wants: async (
      member: Member,
      notification: Pick<Notification, "reason" | "plugin" | "community">,
    ): Promise<boolean> => {
      const source = sourceOf(notification);
      if (source === LOCKED) return true;
      const { known, settings, muted } = await refresh(member);
      return !known || choiceFor(applied(settings, muted), source).show;
    },

    /** Whether the member's choices are known, read now if they are due. Until they are, their notices wait. */
    known: async (member: Member): Promise<boolean> => (await refresh(member)).known,

    /** The record may have changed elsewhere, so it is read again before anything is listed by it. */
    changedElsewhere: (userId: string): Promise<void> => choices.changed(userId),
  };
}

/** A save of nothing but what was hidden before is never invalid; a conflict is tried again. */
const refused = (reason: ReadFailure | "invalid_request" | "full" | "conflict"): ReadFailure =>
  reason === "invalid_request" || reason === "full" || reason === "conflict" ? "failed" : reason;

export type NotificationSettings = ReturnType<typeof createNotificationSettings>;
