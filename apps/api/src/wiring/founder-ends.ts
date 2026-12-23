// Ending the founder status a founding left on the group host: every five minutes the host is asked whom unset's
// admissions made founders, and each whose founding must be over by now is ended (libs/atproto/group-host/founders.ts).
import type { GroupFounders } from "../libs/atproto/group-host/founders.ts";
import type { Logger } from "../shared/log/index.ts";
import type { JobsWiring } from "./jobs.ts";

/** Longer than any founding takes, each of its calls being cut off after ten seconds. */
const FOUNDING_MS = 2 * 60_000;

type Deps = { readonly log: Logger; readonly founders: GroupFounders; readonly now?: () => Date };

export function createFounderEndPass({ log, founders, now = () => new Date() }: Deps) {
  return async (signal: AbortSignal): Promise<void> => {
    const { left, all } = await founders.admittedBefore(new Date(now().getTime() - FOUNDING_MS));
    // Older ones may be left further down, where this did not look.
    if (!all) log.warn("community.founder_kept", { kind: "FounderListCut" });
    let count = 0;
    for (const member of left) {
      signal.throwIfAborted();
      const status = await founders.end(member);
      if (status >= 200 && status < 300) count += 1;
      else log.warn("community.founder_kept", { status });
    }
    if (count > 0) log.info("community.founder_ended", { count });
  };
}

export function wireFounderEnds(deps: Deps, jobs: NonNullable<JobsWiring>) {
  const pass = createFounderEndPass(deps);
  return jobs.start({
    name: "community-founder-ends",
    sweeps: [{ id: "left", cron: "*/5 * * * *" }],
    timeoutMs: 60_000,
    run: (_id, signal) => pass(signal),
  });
}
