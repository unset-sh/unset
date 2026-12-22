// Events Core runs plugins for, on a shared queue (libs/valkey/plugin-events.ts) read by the plugin worker
// (server/jobs/plugin-worker.ts). Publishing is idempotent by key; an event goes to one worker at a time and is redelivered
// if unfinished.
import { type EventName, isEvent } from "@unset-sh/plugin-contract";
import type { RunOutcome } from "@unset-sh/plugin-sdk";
import { type Did, parseDid } from "../identity/index.ts";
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
  /**
   * Adds the event unless one with the same key was added within `dedupeMs`: 0 when it was not added, otherwise how
   * many events the queue holds now.
   */
  publish(event: PluginEvent, key: string, dedupeMs: number): Promise<number>;
  /**
   * Up to `count` events for `consumer`: those left unfinished for `retryMs` first, then new ones, waiting `blockMs`.
   */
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

/** One event of one member's for one of their plugins. */
export type Occurrence = {
  readonly did: Did;
  readonly plugin: string;
  readonly event: MemberEvent;
  /** When it happened, as the event's lexicon tells the plugin. */
  readonly at: string;
};

/** The occurrence as its job carries it: identifiers only, read back with `parseOccurrence`. */
export const occurrenceId = ({ did, plugin, event, at }: Occurrence): string => `${event}/${at}/${plugin}/${did}`;

const NAME = /^[a-z][a-z0-9-]{1,39}$/;
const isMemberEvent = (name: string): name is MemberEvent => isEvent(name) && !Object.hasOwn(SCHEDULES, name);
const isInstant = (text: string): boolean => {
  const time = Date.parse(text);
  return !Number.isNaN(time) && new Date(time).toISOString() === text;
};

/** The occurrence an id names; null when it names none this build knows, as after its event was withdrawn. */
export function parseOccurrence(id: string): Occurrence | null {
  const [event = "", at = "", plugin = "", member = "", ...rest] = id.split("/");
  const did = parseDid(member);
  if (did === null || rest.length > 0 || !isMemberEvent(event) || !NAME.test(plugin) || !isInstant(at)) return null;
  return { did, plugin, event, at };
}

/**
 * Asks for a run for each of the member's enabled installations that holds `event`, which happened at `at`. Throws when
 * the store cannot answer or the queue did not take one. Whether each run may go ahead is decided when it starts
 * (Plugins.runEvent).
 */
export async function raiseFor(
  ports: {
    readonly installations: Pick<InstallationStore, "list">;
    readonly enqueue: (id: string) => Promise<void>;
  },
  did: Did,
  event: MemberEvent,
  at: string,
): Promise<void> {
  const holding = [...(await ports.installations.list(did))].filter(
    ([, state]) => state.enabled && state.operations.includes(event),
  );
  await Promise.all(holding.map(([plugin]) => ports.enqueue(occurrenceId({ did, plugin, event, at }))));
}

const PAGE = 200;

/** Raises each scheduled event for each installation now due; answers how many were newly queued. */
export async function schedule(ports: {
  readonly installations: Pick<InstallationStore, "granting">;
  readonly queue: Pick<EventQueue, "publish">;
  readonly now?: () => number;
}): Promise<number> {
  const now = (ports.now ?? Date.now)();
  let queued = 0;
  for (const event of Object.keys(SCHEDULES) as ScheduledEvent[]) {
    let after: { readonly did: Did; readonly plugin: string } | undefined;
    // shortcut: every installation granting it is read each minute; past a few thousand, keep due times in Valkey.
    for (;;) {
      const page = await ports.installations.granting(event, after, PAGE);
      for (const { did, plugin } of page) {
        const due = scheduledDue(event, did, plugin, now);
        if (due === null) continue;
        const input = { $type: event, at: due.at };
        if ((await ports.queue.publish({ did, plugin, event, input }, due.key, 2 * SCHEDULES[event])) > 0) queued++;
      }
      if (page.length < PAGE) break;
      after = page.at(-1);
    }
  }
  return queued;
}
