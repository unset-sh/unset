// Which senders a member wants shown and counted on the badge: sh.unset.notification.settings/self in their private
// space (packages/lexicons/lexicons/sh/unset/notification/settings.json). Delivery reads a cached copy, never the PDS on each send; a
// mute is a preference, so settings that cannot be read deliver as if nothing were muted.
import { sh } from "@unset-sh/lexicons";
import type { Did } from "../identity/index.ts";
import type { StoreFailure } from "../profile/store.ts";
import type { Notification } from "./notifications.ts";

export const SETTINGS_COLLECTION = sh.unset.notification.settings.$nsid;
export const SETTINGS_KEY = "self";

/** A sender: the account's own security, people (follows and friendships), or one plugin by its manifest name. */
export type Source = "security" | "people" | "communities" | `community:${Did}` | `plugin:${string}`;

/** Sign-in and Messages key alerts: always shown and counted (Alex, 2026-12-10). */
export const LOCKED: Source = "security";

export type Choice = { readonly show: boolean; readonly badge: boolean };
export const DEFAULT_CHOICE: Choice = { show: true, badge: true };

/** The member's choices, only for senders they changed. */
export type Settings = ReadonlyMap<Source, Choice>;

const PLUGIN = /^plugin:[a-z][a-z0-9-]{1,39}$/;
const COMMUNITY = /^community:did:plc:[a-z2-7]{24}$/;
const COMMUNITY_REASONS: ReadonlySet<string> = new Set(["community_join_request", "community_accepted"]);
const SECURITY_REASONS: ReadonlySet<string> = new Set(["sign_in", "chat_key_reset", "chat_history_deleted"]);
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
  if (SECURITY_REASONS.has(notification.reason)) return "security";
  if (COMMUNITY_REASONS.has(notification.reason))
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

const entriesOf = (stored: unknown): readonly unknown[] => {
  if (typeof stored !== "object" || stored === null || Array.isArray(stored)) return [];
  const sources = (stored as Record<string, unknown>).sources;
  return Array.isArray(sources) ? sources.slice(0, MAX_SOURCES) : [];
};

/** The settings a stored record (or null) holds, as the lexicon reads it: the first entry for a sender wins. */
export function readSettings(stored: unknown): Settings {
  const settings = new Map<Source, Choice>();
  for (const entry of entriesOf(stored)) {
    if (typeof entry !== "object" || entry === null) continue;
    const { source, show, badge } = entry as Record<string, unknown>;
    const parsed = parseSource(source);
    if (parsed === null || settings.has(parsed)) continue;
    settings.set(parsed, { show: show !== false, badge: badge !== false });
  }
  return settings;
}

/** One change a save asks for: the fields given are set, the others kept. */
export type Change = { readonly source: string; readonly show?: boolean; readonly badge?: boolean };

/**
 * The record to write over `existing` with `changes` applied, keeping fields this version does not know, or null when a
 * change names a sender the member cannot change. A sender back to the defaults leaves the record.
 */
export function withChanges(existing: unknown, changes: readonly Change[], now: string) {
  const settings = new Map(readSettings(existing));
  for (const change of changes) {
    const source = parseSource(change.source);
    if (source === null) return null;
    const before = settings.get(source) ?? DEFAULT_CHOICE;
    settings.set(source, { show: change.show ?? before.show, badge: change.badge ?? before.badge });
  }
  return recordOf(existing, settings, now);
}

/** The record without `source`'s entry, or null when it holds none. */
export function withoutSource(existing: unknown, source: Source, now: string) {
  const settings = new Map(readSettings(existing));
  if (!settings.delete(source)) return null;
  return recordOf(existing, settings, now);
}

function recordOf(existing: unknown, settings: Settings, now: string) {
  const kept = typeof existing === "object" && existing !== null && !Array.isArray(existing) ? existing : {};
  const sources = [...settings]
    .filter(([source, choice]) => {
      const fallback = source.startsWith("community:")
        ? (settings.get("communities") ?? DEFAULT_CHOICE)
        : DEFAULT_CHOICE;
      return choice.show !== fallback.show || choice.badge !== fallback.badge;
    })
    .map(([source, choice]) => ({ source, show: choice.show, badge: choice.badge }));
  if (sources.length > MAX_SOURCES) return null;
  return { ...kept, $type: SETTINGS_COLLECTION, sources, updatedAt: now };
}

/** The record in the member's private space, read with its CID and written only over the CID read. */
export type SettingsStore = {
  load(did: Did): Promise<{ ok: true; value: unknown; cid: string | null } | { ok: false; failure: StoreFailure }>;
  saveOver(
    did: Did,
    record: Readonly<Record<string, unknown>>,
    cid: string | null,
  ): Promise<{ ok: true } | { ok: false; failure: StoreFailure | "conflict" }>;
};

/** The cached copy delivery reads: the settings, or that they could not be read. */
export type Cached = { readonly kind: "read"; readonly settings: Settings } | { readonly kind: "unreadable" };

export type SettingsCache = {
  readonly get: (did: Did) => Promise<Cached | null>;
  /** Replaces the copy: a save's, made under the member's lock. */
  readonly put: (did: Did, value: Cached) => Promise<void>;
  /** Stores the copy unless one is there, so a read made outside the lock never replaces a save's. */
  readonly fill: (did: Did, value: Cached) => Promise<void>;
  /** Drops the copy, and keeps a read already in flight from filling it again with what it read. */
  readonly drop: (did: Did) => Promise<void>;
};

type Failure = "session_ended" | "scope_missing" | "pds_unreachable" | "failed";
const failureOf = (failure: StoreFailure): Failure =>
  failure === "session_ended" || failure === "scope_missing" || failure === "pds_unreachable" ? failure : "failed";

export type SettingsPorts = {
  readonly store: SettingsStore;
  readonly cache: SettingsCache;
  /** Runs one member's read, change and write alone, across API processes. */
  readonly serialize: <T>(did: Did, work: () => Promise<T>) => Promise<T>;
  /** Asks the member's space host to report changes to their private space, so a copy is dropped when it changes. */
  readonly watch: (did: Did) => Promise<void>;
  readonly now: () => string;
};

export function createNotificationSettings({ store, cache, serialize, watch, now }: SettingsPorts) {
  // The cache and the watch log their own failures (server/notification-settings.ts); the record stays the truth.
  // ast-grep-ignore: no-silent-catch
  const remember = (did: Did, value: Cached) => cache.put(did, value).catch(() => undefined);
  const fill = (did: Did, value: Cached) => {
    // ast-grep-ignore: no-silent-catch
    if (value.kind === "read") void watch(did).catch(() => undefined);
    // ast-grep-ignore: no-silent-catch
    return cache.fill(did, value).catch(() => undefined);
  };
  const rewrite = (did: Did, build: (existing: unknown) => Record<string, unknown> | null | "invalid") =>
    serialize(did, async () => {
      const loaded = await store.load(did);
      if (!loaded.ok) return { ok: false as const, reason: failureOf(loaded.failure) };
      const record = build(loaded.value);
      if (record === "invalid") return { ok: false as const, reason: "invalid_request" as const };
      if (record === null) return { ok: true as const, settings: readSettings(loaded.value) };
      const saved = await store.saveOver(did, record, loaded.cid);
      if (!saved.ok) {
        // ast-grep-ignore: no-silent-catch
        if (saved.failure === "conflict") await cache.drop(did).catch(() => undefined);
        return {
          ok: false as const,
          reason: saved.failure === "conflict" ? ("conflict" as const) : failureOf(saved.failure),
        };
      }
      const settings = readSettings(record);
      // ast-grep-ignore: no-silent-catch
      void watch(did).catch(() => undefined);
      await remember(did, { kind: "read", settings });
      return { ok: true as const, settings };
    });

  return {
    /** The member's settings, read from their space; the cache takes what was read. */
    async get(did: Did) {
      const loaded = await store.load(did);
      if (!loaded.ok) return { ok: false as const, reason: failureOf(loaded.failure) };
      const settings = readSettings(loaded.value);
      await fill(did, { kind: "read", settings });
      return { ok: true as const, settings };
    },

    /** Applies the changes over the stored record. A change to security or an unknown sender is refused. */
    edit(did: Did, changes: readonly Change[]) {
      return rewrite(did, (existing) => withChanges(existing, changes, now()) ?? "invalid");
    },

    /** Drops a sender's entry, as its plugin is removed. */
    forget(did: Did, source: Source) {
      return rewrite(did, (existing) => withoutSource(existing, source, now()));
    },

    /**
     * What to do with a notification for `did`: from the cache, filled from their space once on a miss. Settings that
     * cannot be read, or a cache that cannot answer, mean shown and counted.
     */
    choose: async (did: Did, notification: Pick<Notification, "reason" | "plugin" | "community">): Promise<Choice> => {
      const source = sourceOf(notification);
      if (source === LOCKED) return DEFAULT_CHOICE;
      let cached: Cached | null;
      try {
        cached = await cache.get(did);
      } catch {
        return DEFAULT_CHOICE;
      }
      if (cached === null) {
        const loaded = await store.load(did).catch(() => null);
        cached = loaded?.ok === true ? { kind: "read", settings: readSettings(loaded.value) } : { kind: "unreadable" };
        await fill(did, cached);
      }
      return cached.kind === "read" ? choiceFor(cached.settings, source) : DEFAULT_CHOICE;
    },

    /** Forgets the cached copy, so the next notification reads the space again. */
    changedElsewhere: (did: Did) => cache.drop(did),
  };
}

export type NotificationSettings = ReturnType<typeof createNotificationSettings>;
