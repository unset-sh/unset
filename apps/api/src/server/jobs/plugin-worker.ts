// The plugin worker's loop (entry: src/plugin-worker.ts), a process apart from the API, as the graph worker is. It holds
// no shared secret (decision 9): the API raises the scheduled events and starts each run, and the worker asks it to over
// HTTP with a short-lived token (libs/plugin-worker). Each minute it asks the API to raise the hourly and daily events
// for installations that are due; the queue keeps one per installation and period, however many workers ask. Between
// those it takes events off the queue (the API raises member events there too) and asks the API to run each plugin. A run the runner
// could not start is tried again later, up to MAX_DELIVERIES times; a plugin's own failure is not retried. Logs carry
// counts and reasons, never members or plugins.
import type { EventQueue, RunEnd, Taken } from "../../domains/plugins/events.ts";
import type { Logger } from "../../shared/log/index.ts";

/** Times one event is handed out before it is given up on. */
export const MAX_DELIVERIES = 3;
/** How long a taken event may stay unfinished before another worker takes it again. */
export const RETRY_MS = 5 * 60_000;
const SCHEDULE_EVERY_MS = 60_000;
const BATCH = 4;
/** An id the queue never gives: asking whether it is held only shows that the queue answers. */
const NO_EVENT = "0-0";

/** What the worker asks the API for; each method throws when the API did not answer. */
export type PluginWorkerApi = {
  /** Raises the scheduled events now due; how many were newly queued. */
  schedule(): Promise<number>;
  /**
   * Runs the plugin for the delivery `id` names, which the API reads from the queue itself; null when there is nothing
   * to run (the member no longer grants it, or the queue no longer holds it as handed out).
   */
  runEvent(id: string): Promise<RunEnd | null>;
};

export type PluginWorkerPorts = {
  readonly api: PluginWorkerApi;
  readonly queue: Pick<EventQueue, "take" | "finish" | "held">;
  readonly log: Logger;
  readonly consumer: string;
  readonly now?: () => number;
  /** Called whenever the queue has answered and after each event, so a stuck loop or a silent queue stops it. */
  readonly beat?: () => void;
};

const retried = (outcome: RunEnd | null) => outcome !== null && !outcome.ok && outcome.error === "unavailable";

/** Takes up to BATCH events, waiting `blockMs` for one, and runs each; answers how many were taken. */
export async function handle(ports: PluginWorkerPorts, blockMs: number): Promise<number> {
  const taken = await ports.queue.take(ports.consumer, BATCH, blockMs, RETRY_MS);
  ports.beat?.();
  await Promise.all(
    taken.map(async (event) => {
      await handleOne(ports, event);
      ports.beat?.();
    }),
  );
  return taken.length;
}

async function handleOne(ports: PluginWorkerPorts, event: Taken): Promise<void> {
  const outcome = await ports.api.runEvent(event.id).catch((): RunEnd => ({ ok: false, error: "unavailable" }));
  if (retried(outcome) && event.deliveries < MAX_DELIVERIES) return;
  if (retried(outcome)) ports.log.warn("plugin.event_dropped");
  else if (outcome !== null && !outcome.ok) ports.log.info("plugin.event_failed", { reason: outcome.error });
  await ports.queue.finish(event.id);
}

/**
 * Asks the API to raise what is due. While the API is away no event is taken, since each would use up its tries, but the
 * worker is well as long as the queue answers: a restart would not bring the API back.
 */
async function schedule({ api, queue, beat }: PluginWorkerPorts): Promise<number> {
  try {
    return await api.schedule();
  } catch (error) {
    await queue.held(NO_EVENT);
    beat?.();
    throw error;
  }
}

/** Runs until `signal` aborts; a queue or store that fails is waited out with backoff, never a crash. */
export async function runPluginWorker(ports: PluginWorkerPorts, signal: AbortSignal): Promise<void> {
  const now = ports.now ?? Date.now;
  let nextSchedule = 0;
  let failures = 0;
  while (!signal.aborted) {
    try {
      if (now() >= nextSchedule) {
        const queued = await schedule(ports);
        if (queued > 0) ports.log.info("plugin.events_queued", { count: queued });
        nextSchedule = now() + SCHEDULE_EVERY_MS;
      }
      await handle(ports, 5_000);
      failures = 0;
    } catch {
      failures = Math.min(failures + 1, 6);
      ports.log.warn("plugin.worker_failed", { attempt: failures });
      await Bun.sleep(Math.min(60_000, 1_000 * 2 ** failures));
    }
  }
}
