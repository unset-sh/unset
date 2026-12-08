// Events Core runs plugins for, on a shared queue (adapters/valkey/plugin-events.ts) that the plugin worker
// (server/plugin-worker.ts) reads. Publishing is idempotent by key, so any number of producers may raise the same
// event; each event is handed to one worker at a time, and one left unfinished is handed out again.
import type { EventName } from "@unset-sh/plugin-contract";
import type { Did } from "../identity/index.ts";

export type PluginEvent = {
  readonly did: Did;
  readonly plugin: string;
  readonly event: EventName;
  /** What the plugin's backend is given: the event's lexicon object. */
  readonly input: unknown;
};

export type Taken = PluginEvent & {
  /** The queue's id for this delivery, to finish it with. */
  readonly id: string;
  /** How many times it has been handed out, this time included. */
  readonly deliveries: number;
};

/** Each method throws when the queue cannot answer. */
export type EventQueue = {
  /** Adds the event unless one with the same key was added within `dedupeMs`; true when added. */
  publish(event: PluginEvent, key: string, dedupeMs: number): Promise<boolean>;
  /** Up to `count` events for `consumer`: those left unfinished for `retryMs` first, then new ones, waiting `blockMs`. */
  take(consumer: string, count: number, blockMs: number, retryMs: number): Promise<readonly Taken[]>;
  /** The event is handled, or given up on: it is not handed out again. */
  finish(id: string): Promise<void>;
};

const HOUR_MS = 3_600_000;

/**
 * The hour an installation's hourly event is for at `now`, once its place in the hour has come; null before then.
 * Each installation's place is its own (a hash of who and what), so the hour's runs spread out rather than all start on
 * the hour.
 */
export function hourlyDue(did: Did, plugin: string, now: number): { readonly key: string; readonly at: string } | null {
  const hour = Math.floor(now / HOUR_MS) * HOUR_MS;
  const digest = new Bun.CryptoHasher("sha256").update(`${did}/${plugin}`).digest();
  const offset = digest.readUInt32BE(0) % HOUR_MS;
  if (now - hour < offset) return null;
  const at = new Date(hour).toISOString();
  return { key: `sh.unset.plugin.event.hourly:${did}/${plugin}:${at}`, at };
}
