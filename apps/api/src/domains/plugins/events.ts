// Events Core runs plugins for, on a shared queue (adapters/valkey/plugin-events.ts) read by the plugin worker
// (server/plugin-worker.ts). Publishing is idempotent by key; an event goes to one worker at a time and is redelivered
// if unfinished.
import type { EventName } from "@unset-sh/plugin-contract";
import type { Did } from "../identity/index.ts";
import type { InstallationStore } from "./index.ts";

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
  /**
   * Up to `count` events for `consumer`: those left unfinished for `retryMs` first, then new ones, waiting `blockMs`.
   */
  take(consumer: string, count: number, blockMs: number, retryMs: number): Promise<readonly Taken[]>;
  /** The event is handled, or given up on: it is not handed out again. */
  finish(id: string): Promise<void>;
};

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** The scheduled events, by how often each comes. */
export const SCHEDULES = {
  "sh.unset.plugin.event.hourly": HOUR_MS,
  "sh.unset.plugin.event.daily": DAY_MS,
} as const satisfies Partial<Record<EventName, number>>;
export type ScheduledEvent = keyof typeof SCHEDULES;

/**
 * The period (hour or UTC day) an installation's scheduled event is for at `now`, once its place in the period (a hash
 * of who and what) has come; null before.
 */
export function scheduledDue(
  event: ScheduledEvent,
  did: Did,
  plugin: string,
  now: number,
): { readonly key: string; readonly at: string } | null {
  const period = SCHEDULES[event];
  const start = Math.floor(now / period) * period;
  const digest = new Bun.CryptoHasher("sha256").update(`${did}/${plugin}`).digest();
  const offset = digest.readUInt32BE(0) % period;
  if (now - start < offset) return null;
  const at = new Date(start).toISOString();
  return { key: `${event}:${did}/${plugin}:${at}`, at };
}

/** An event about one member: Core raised it, and it runs each of their plugins that was granted it. */
export type MemberEvent = Exclude<EventName, ScheduledEvent>;

/**
 * Queues `event` for each of the member's enabled installations that holds it; `key` names this occurrence, so raising
 * it again queues nothing. Answers how many were newly queued; throws when the store or queue cannot answer. Whether
 * each run may go ahead is decided again when it starts (Plugins.runEvent).
 */
export async function raiseFor(
  ports: { readonly installations: Pick<InstallationStore, "list">; readonly queue: EventQueue },
  did: Did,
  event: MemberEvent,
  input: object,
  key: string,
): Promise<number> {
  const installed = await ports.installations.list(did);
  let queued = 0;
  for (const [plugin, state] of installed) {
    if (!state.enabled || !state.operations.includes(event)) continue;
    const published = await ports.queue.publish(
      { did, plugin, event, input: { $type: event, ...input } },
      `${event}:${did}/${plugin}:${key}`,
      DAY_MS,
    );
    if (published) queued++;
  }
  return queued;
}
