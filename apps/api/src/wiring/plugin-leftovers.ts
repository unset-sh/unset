// What a plugin's write leaves behind when it reaches the store after its member was erased: an empty object under the
// member's DID (libs/plugin-data). Once an hour the stored values of members erased lately are deleted again.
import type { ErasedMembers } from "../modules/account/erasure.ts";
import type { StoredValues } from "../modules/plugins/stored.ts";
import type { Logger } from "../shared/log/index.ts";
import type { JobsWiring } from "./jobs.ts";

/** Longer than the store takes a signed write (a minute) and than a queue outage usually lasts. */
const LATELY_MS = 2 * 24 * 60 * 60 * 1000;

export function wirePluginLeftovers(
  deps: {
    readonly log: Logger;
    readonly erased: Pick<ErasedMembers, "again">;
    readonly storedValues: Pick<StoredValues, "forget">;
  },
  jobs: NonNullable<JobsWiring>,
) {
  return jobs.start({
    name: "plugin-leftovers",
    sweeps: [{ id: "erased", cron: "30 * * * *" }],
    timeoutMs: 5 * 60_000,
    run: async (_id, signal) => {
      const since = new Date(Date.now() - LATELY_MS);
      const count = await deps.erased.again(since, (did) => deps.storedValues.forget(did), signal);
      deps.log.info("plugin.leftovers_done", { count });
    },
  });
}
