// Events Core runs plugins for, on a shared queue (adapters/valkey/plugin-events.ts) that the plugin worker
// (server/plugin-worker.ts) reads. Publishing is idempotent by key, so any number of producers may raise the same
// event; each event is handed to one worker at a time, and one left unfinished is handed out again.
import type { EventName } from "@unset-sh/plugin-contract";
import type { RunOutcome } from "@unset-sh/plugin-sdk";
import type { Did } from "../identity/index.ts";
import type { InstallationStore } from "./index.ts";

export type PluginEvent = {
  readonly did: Did;
  readonly plugin: string;
  readonly event: EventName;
  /** What the plugin's backend is given: the event's lexicon object. */
  readonly input: unknown;
};

/** How an event's run ended, without the plugin's answer, which the worker is never given. */
export type RunEnd = { readonly ok: true } | Extract<RunOutcome, { readonly ok: false }>;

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
  /**
   * The event a delivery id names, read from the queue itself, while it is handed out and unfinished: `unknown` when no
   * such event is queued, `not_pending` when it was never handed out or is already finished.
   */
  held(id: string): Promise<PluginEvent | "unknown" | "not_pending">;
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

const HOURLY = "sh.unset.plugin.event.hourly";
const PAGE = 200;

/** Raises the hourly event for each installation now due; answers how many were newly queued. */
export async function scheduleHourly(ports: {
  readonly installations: Pick<InstallationStore, "granting">;
  readonly queue: Pick<EventQueue, "publish">;
  readonly now?: () => number;
}): Promise<number> {
  const now = (ports.now ?? Date.now)();
  let after: { readonly did: Did; readonly plugin: string } | undefined;
  let queued = 0;
  // shortcut: every installation granting it is read each minute; past a few thousand, keep due times in Valkey.
  for (;;) {
    const page = await ports.installations.granting(HOURLY, after, PAGE);
    for (const { did, plugin } of page) {
      const due = hourlyDue(did, plugin, now);
      if (due === null) continue;
      const input = { $type: HOURLY, at: due.at };
      if (await ports.queue.publish({ did, plugin, event: HOURLY, input }, due.key, 2 * HOUR_MS)) queued++;
    }
    if (page.length < PAGE) return queued;
    after = page.at(-1);
  }
}
