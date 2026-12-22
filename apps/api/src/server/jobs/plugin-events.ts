// The job for one event about a member and one of their plugins (domains/plugins/events.ts). It carries identifiers
// only: whether the plugin may run is read when it starts, and again for every call it makes. A run that could not be
// made or was cut off fails its job, which the queue tries again; what the plugin itself does wrong is logged and over.
import { type Occurrence, parseOccurrence } from "../../domains/plugins/events.ts";
import type { RunOutcome } from "../../domains/plugins/index.ts";
import type { Logger } from "../../shared/log/index.ts";

export type PluginEventPorts = {
  /** Plugins.runEvent: null when the plugin may not run for this member now. */
  readonly runEvent: (
    did: Occurrence["did"],
    plugin: string,
    event: Occurrence["event"],
    input: unknown,
    signal: AbortSignal,
  ) => Promise<RunOutcome | null>;
  readonly log: Pick<Logger, "info" | "warn">;
};

/** The runner, the store or the authorizer did not answer, or the run was stopped before it ended. */
class PluginRunUnavailable extends Error {
  override readonly name = "PluginRunUnavailable";
}

export function pluginEventRun({ runEvent, log }: PluginEventPorts) {
  return async (id: string, signal: AbortSignal): Promise<void> => {
    const occurrence = parseOccurrence(id);
    if (occurrence === null) {
      log.warn("plugin.event_unreadable");
      return;
    }
    signal.throwIfAborted();
    const { did, plugin, event, at } = occurrence;
    const outcome = await runEvent(did, plugin, event, { $type: event, at }, signal);
    if (outcome === null || outcome.ok) return;
    if (outcome.error === "unavailable") throw new PluginRunUnavailable();
    log.info("plugin.event_failed", { reason: outcome.error });
  };
}
