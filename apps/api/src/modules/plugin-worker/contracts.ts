// What the plugin worker's routes need: its sessions (domains/plugins/worker-session.ts), and the two things it asks
// the API to do, raise the hourly events and run one plugin for an event the queue holds as handed out.
import type { RunOutcome } from "@unset-sh/plugin-sdk";
import type { PluginEvent } from "../../domains/plugins/events.ts";
import type { WorkerSessions } from "../../domains/plugins/worker-session.ts";

export type PluginWorkerPort = WorkerSessions & {
  /** Raises the hourly event for each installation now due; how many were newly queued. Throws when it cannot. */
  schedule(): Promise<number>;
  /** The queue's own event for a delivery id, while it is handed out and unfinished (EventQueue.held). Throws when the queue cannot answer. */
  held(id: string): Promise<PluginEvent | "unknown" | "not_pending">;
  /** plugins.runEvent: null when the member no longer grants it. */
  runEvent(event: PluginEvent): Promise<RunOutcome | null>;
};
