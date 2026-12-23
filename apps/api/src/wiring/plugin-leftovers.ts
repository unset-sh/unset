// What a plugin's write leaves behind when it reaches the store after its member was erased: an empty object under the
// member's DID (libs/plugin-data). Once an hour the stored values of erased members are deleted again, each until that has
// succeeded a day after they were erased.
import type { ErasedMembers } from "../modules/account/erasure.ts";
import type { StoredValues } from "../modules/plugins/stored.ts";
import type { Logger } from "../shared/log/index.ts";
import type { JobsWiring } from "./jobs.ts";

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
      const count = await deps.erased.again((did, still) => deps.storedValues.forget(did, still), signal);
      deps.log.info("plugin.leftovers_done", { count });
    },
  });
}
