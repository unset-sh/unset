// Taking back unset's access to communities whose member deleted their account: every minute, what is due is asked for at
// its community's server, and what was kept as long as it may be is dropped (libs/postgres/group-grant-ends.ts).
import type { EndedGrant, Revocation } from "../libs/atproto/group-host/revoke.ts";
import type { GrantEnd, GroupGrantEnds } from "../libs/postgres/group-grant-ends.ts";
import type { Logger } from "../shared/log/index.ts";
import type { JobsWiring } from "./jobs.ts";

const EVERY_MS = 60_000;
/** Asked at once: a server that never answers holds up only the others of its batch, for ten seconds. */
const BATCH = 20;

type Deps = {
  readonly log: Logger;
  readonly ends: Omit<GroupGrantEnds<EndedGrant>, "retire" | "overdue">;
  readonly revoke: (grant: EndedGrant, signal: AbortSignal) => Promise<Revocation>;
  readonly now?: () => Date;
};

export function createGrantEndPass({ log, ends, revoke, now = () => new Date() }: Deps) {
  const end = async (grant: GrantEnd<EndedGrant>, signal: AbortSignal) => {
    const { id } = grant;
    if ("closed" in grant) {
      if (grant.closed === "unreadable") await ends.drop(id);
      return grant.closed;
    }
    const answer = await revoke(grant.value, signal);
    if (answer.outcome !== "later") await ends.drop(id);
    else if (answer.notBefore !== undefined) await ends.notBefore(id, answer.notBefore);
    return answer.outcome;
  };
  return async (signal: AbortSignal): Promise<void> => {
    // Those that would outstay their time before the next pass go now.
    const { count, untried } = await ends.dropExpired(new Date(now().getTime() + EVERY_MS));
    if (count > untried) log.warn("community.grant_unrevoked", { count: count - untried, reason: "expired" });
    if (untried > 0) log.warn("community.grant_unrevoked", { count: untried, reason: "never_tried" });
    for (;;) {
      signal.throwIfAborted();
      const due = await ends.take(now(), BATCH);
      if (due.length === 0) return;
      const ended = await Promise.all(due.map((grant) => end(grant, signal)));
      const revoked = ended.filter((outcome) => outcome === "revoked").length;
      if (revoked > 0) log.info("community.grant_revoked", { count: revoked });
      for (const reason of ["refused", "unreadable"] as const) {
        const dropped = ended.filter((outcome) => outcome === reason).length;
        if (dropped > 0) log.warn("community.grant_unrevoked", { count: dropped, reason });
      }
    }
  };
}

export function wireGrantEnds(deps: Deps, jobs: NonNullable<JobsWiring>) {
  const pass = createGrantEndPass(deps);
  return jobs.start({
    name: "community-grant-ends",
    sweeps: [{ id: "due", cron: "* * * * *" }],
    timeoutMs: 5 * EVERY_MS,
    run: (_id, signal) => pass(signal),
  });
}
