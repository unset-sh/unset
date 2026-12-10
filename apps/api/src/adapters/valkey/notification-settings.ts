// Delivery's copy of each member's notification settings (domains/notifications/settings.ts), in the cache Valkey or,
// without one, this process. A copy lives an hour, or five minutes when the space could not be read, and is replaced
// by a save; the record in the member's space stays the truth.
import type { Did } from "../../domains/identity/index.ts";
import {
  type Cached,
  type Choice,
  parseSource,
  type SettingsCache,
  type Source,
} from "../../domains/notifications/settings.ts";
import { clientOf, type ValkeyOptions } from "./client.ts";

export const READ_TTL_MS = 60 * 60_000;
export const UNREADABLE_TTL_MS = 5 * 60_000;
const LOCAL_MAX = 10_000;

const keyOf = (did: Did) => `notification-settings:${did}`;
const ttlOf = (value: Cached) => (value.kind === "read" ? READ_TTL_MS : UNREADABLE_TTL_MS);

const encode = (value: Cached): string =>
  JSON.stringify(
    value.kind === "read"
      ? { kind: "read", sources: [...value.settings].map(([source, c]) => [source, c.show, c.badge]) }
      : { kind: "unreadable" },
  );

/** A stored copy, or null for one this version cannot read, which then counts as a miss. */
function decode(text: string): Cached | null {
  try {
    const parsed = JSON.parse(text) as { kind?: unknown; sources?: unknown };
    if (parsed.kind === "unreadable") return { kind: "unreadable" };
    if (parsed.kind !== "read" || !Array.isArray(parsed.sources)) return null;
    const settings = new Map<Source, Choice>();
    for (const entry of parsed.sources as unknown[]) {
      if (!Array.isArray(entry)) return null;
      const [raw, show, badge] = entry as unknown[];
      const source = parseSource(raw);
      if (source === null || typeof show !== "boolean" || typeof badge !== "boolean") return null;
      settings.set(source, { show, badge });
    }
    return { kind: "read", settings };
  } catch {
    return null;
  }
}

export function createSettingsCache(options: ValkeyOptions): SettingsCache {
  const client = clientOf(options);
  return {
    async get(did) {
      const text = await client.get(keyOf(did));
      return text === null ? null : decode(text);
    },
    async put(did, value) {
      await client.send("SET", [keyOf(did), encode(value), "PX", String(ttlOf(value))]);
    },
    async fill(did, value) {
      await client.send("SET", [keyOf(did), encode(value), "PX", String(ttlOf(value)), "NX"]);
    },
    async drop(did) {
      await client.del(keyOf(did));
    },
  };
}

/** The same copies in this process alone, for a deployment without Valkey. */
export function createLocalSettingsCache(now: () => number = Date.now): SettingsCache {
  const copies = new Map<Did, { readonly value: Cached; readonly until: number }>();
  const live = (did: Did) => {
    const copy = copies.get(did);
    if (copy === undefined) return null;
    if (copy.until > now()) return copy.value;
    copies.delete(did);
    return null;
  };
  const cache: SettingsCache = {
    get: async (did) => live(did),
    async fill(did, value) {
      if (live(did) === null) await cache.put(did, value);
    },
    async put(did, value) {
      copies.delete(did);
      if (copies.size >= LOCAL_MAX) {
        const oldest = copies.keys().next();
        if (!oldest.done) copies.delete(oldest.value);
      }
      copies.set(did, { value, until: now() + ttlOf(value) });
    },
    async drop(did) {
      copies.delete(did);
    },
  };
  return cache;
}
