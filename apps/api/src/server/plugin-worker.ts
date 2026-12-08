// The plugin worker's loop (entry: src/plugin-worker.ts), a process apart from the API, as the graph worker is. Each
// minute it raises the hourly event for every installation that granted it and whose place in the hour has come; the
// queue keeps one per installation and hour, however many workers raise it. Between those it takes events off the
// queue and runs each plugin for its member. A run the runner could not start is tried again later, up to
// MAX_DELIVERIES times; a plugin's own failure is not retried. Logs carry counts and reasons, never members or plugins.
import type { RunOutcome } from "@unset-sh/plugin-sdk";
import type { Did } from "../domains/identity/index.ts";
import { type EventQueue, hourlyDue, type Taken } from "../domains/plugins/events.ts";
import type { InstallationStore, Plugins } from "../domains/plugins/index.ts";
import type { Logger } from "../shared/log/index.ts";

/** Times one event is handed out before it is given up on. */
export const MAX_DELIVERIES = 3;
/** How long a taken event may stay unfinished before another worker takes it again. */
export const RETRY_MS = 5 * 60_000;
const SCHEDULE_EVERY_MS = 60_000;
const PAGE = 200;
const BATCH = 4;
const HOURLY = "sh.unset.plugin.event.hourly";

export type PluginWorkerPorts = {
  readonly installations: Pick<InstallationStore, "granting">;
  readonly plugins: Pick<Plugins, "runEvent">;
  readonly queue: EventQueue;
  readonly log: Logger;
  readonly consumer: string;
  readonly now?: () => number;
};

/** Raises the hourly event for each installation now due; answers how many were newly queued. */
export async function schedule(ports: PluginWorkerPorts): Promise<number> {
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
      if (await ports.queue.publish({ did, plugin, event: HOURLY, input }, due.key, 2 * 3_600_000)) queued++;
    }
    if (page.length < PAGE) return queued;
    after = page.at(-1);
  }
}

const retried = (outcome: RunOutcome | null) => outcome !== null && !outcome.ok && outcome.error === "unavailable";

/** Takes up to BATCH events, waiting `blockMs` for one, and runs each; answers how many were taken. */
export async function handle(ports: PluginWorkerPorts, blockMs: number): Promise<number> {
  const taken = await ports.queue.take(ports.consumer, BATCH, blockMs, RETRY_MS);
  await Promise.all(taken.map((event) => handleOne(ports, event)));
  return taken.length;
}

async function handleOne(ports: PluginWorkerPorts, event: Taken): Promise<void> {
  const outcome = await ports.plugins
    .runEvent(event.did, event.plugin, event.event, event.input)
    .catch((): RunOutcome => ({ ok: false, error: "unavailable" }));
  if (retried(outcome) && event.deliveries < MAX_DELIVERIES) return;
  if (retried(outcome)) ports.log.warn("plugin.event_dropped");
  else if (outcome !== null && !outcome.ok) ports.log.info("plugin.event_failed", { reason: outcome.error });
  await ports.queue.finish(event.id);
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
