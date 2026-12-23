// The events about a member that Core raises for their plugins, one background job each (modules/plugins/plugin-events.ts).
import type { EventName } from "@unset-sh/plugin-contract";
import type { Did } from "../shared/identity/index.ts";
import { raiseFor } from "../modules/plugins/events.ts";
import type { HeldInstallations, Plugins } from "../modules/plugins/broker.ts";
import { pluginEventRun } from "../modules/plugins/plugin-events.ts";
import type { Logger } from "../shared/log/index.ts";
import type { JobsWiring } from "./jobs.ts";

export type PluginEventsDeps = {
  readonly log: Logger;
  readonly installations: HeldInstallations;
  readonly plugins: Pick<Plugins, "runEvent" | "release">;
};

/** Starts the job, and answers how to raise an event that happened at `at`. */
export function wirePluginEvents({ log, installations, plugins }: PluginEventsDeps, jobs: NonNullable<JobsWiring>) {
  const { enqueue } = jobs.start({
    name: "plugin-event",
    once: true,
    run: pluginEventRun({ runEvent: plugins.runEvent, log }),
    // Longer than a run may take. Two at once leave half the runner's places to members' own runs.
    timeoutMs: 30_000,
    concurrency: 2,
  });
  // One that could not be queued is logged and dropped: the member's own action has already succeeded, and no row says
  // the event is owed.
  return (did: Did, event: EventName, at: Date): void => {
    raiseFor({ installations, release: plugins.release, enqueue }, did, event, at.toISOString()).catch(() =>
      log.warn("plugin.event_raise_failed"),
    );
  };
}
