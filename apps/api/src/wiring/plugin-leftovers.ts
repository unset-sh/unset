// What a plugin's write leaves behind when it reaches the store after its member was erased: an empty object under the
// member's DID (libs/plugin-data). Once an hour the stored values of members erased lately are deleted again.
import type { ErasedMembers } from "../domains/account/erasure.ts";
import type { Plugins } from "../domains/plugins/index.ts";
import type { Logger } from "../shared/log/index.ts";
import type { JobsWiring } from "./jobs.ts";

/** Longer than the store takes a signed write (a minute) and than a queue outage usually lasts. */
const LATELY_MS = 2 * 24 * 60 * 60 * 1000;
/** Members one run deletes again; more than this in an hour leaves the earliest of them out. */
const LIMIT = 1_000;

export function wirePluginLeftovers(
  deps: {
    readonly log: Logger;
    readonly erased: Pick<ErasedMembers, "again">;
    readonly plugins: Pick<Plugins, "forget">;
  },
  jobs: NonNullable<JobsWiring>,
) {
  return jobs.start({
    name: "plugin-leftovers",
    sweeps: [{ id: "erased", cron: "30 * * * *" }],
    timeoutMs: 5 * 60_000,
    run: async (_id, signal) => {
      const since = new Date(Date.now() - LATELY_MS);
      const count = await deps.erased.again(since, LIMIT, (did) => deps.plugins.forget(did), signal);
      deps.log.info("plugin.leftovers_done", { count });
    },
  });
}
