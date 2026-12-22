// The graph job: retries deliveries, takes in what others left in members' inboxes and repairs lists and public copies,
// inside the API (server/jobs/graph-visit.ts). It is prompted by a space host's callback and by a request that left
// something undone, and looks every few seconds for the members who are due.
import { oauthSessionExists } from "../libs/postgres/oauth-stores.ts";
import type { GraphDue } from "../libs/postgres/graph-due.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import type { Graph } from "../domains/graph/graph.ts";
import { type Did, parseDid } from "../domains/identity/index.ts";
import { NOTIFIED_SWEEP_MS, UNNOTIFIED_SWEEP_MS, visitMember } from "../server/jobs/graph-visit.ts";
import { type Logger, warnOf, warnOnFailure } from "../shared/log/index.ts";
import type { JobsWiring } from "./jobs.ts";

/** The runs that are not for one member. */
const DUE = "due";
const MEMBERS = "members";
/** Members asked for in one look; the rest are still the longest waiting at the next. */
const LOOK = 500;

type GraphJobDeps = {
  readonly log: Logger;
  readonly pool: Pool;
  readonly graphDue: GraphDue;
  /** Whether space hosts tell of changes, so looking at everyone once a day is enough. */
  readonly notified: boolean;
  readonly reconcile: Graph["reconcile"];
  /** Where a member's repo is, as of the last minutes; throws when nobody can say. */
  readonly pdsOf: (did: Did) => Promise<URL>;
};

/** Has a member visited now. A queue that did not take it only leaves that to the next look. */
export type GraphPrompt = (did: Did) => Promise<void>;

export function wireGraphJob(
  { log, pool, graphDue, notified, reconcile, pdsOf }: GraphJobDeps,
  jobs: JobsWiring,
): GraphPrompt {
  const visit = visitMember(
    {
      begin: graphDue.begin,
      done: warnOnFailure(log, "graph.requeue_failed", graphDue.done),
      again: warnOnFailure(log, "graph.requeue_failed", graphDue.again),
      failed: warnOnFailure(log, "graph.requeue_failed", graphDue.failed),
      authorized: async (did) => {
        if (!(await oauthSessionExists(pool, did))) return false;
        // Known before the grant is used, so that one for a server they have left ends instead of writing there
        // (libs/atproto/oauth/oauth-client.ts). A visit that cannot find out is made again.
        await pdsOf(did);
        return true;
      },
      reconcile,
      report: (ok, tries) =>
        ok ? log.info("graph.sync_done", { attempt: tries }) : log.warn("graph.sync_failed", { attempt: tries }),
    },
    { sweepMs: notified ? NOTIFIED_SWEEP_MS : UNNOTIFIED_SWEEP_MS },
  );
  // Like the page job's, a look that fails is made again seconds later and is no job that gave up.
  const look = async () => {
    for (const did of await graphDue.due(LOOK)) await started?.enqueue(did);
  };
  const started = jobs?.start({
    name: "graph",
    timeoutMs: 5 * 60_000,
    // One host that does not answer holds one of them up.
    concurrency: 2,
    sweeps: [
      { id: DUE, cron: "*/5 * * * * *" },
      { id: MEMBERS, cron: notified ? "0 4 * * *" : "*/10 * * * *" },
    ],
    run: async (id, signal) => {
      if (id === DUE) return look().catch(warnOf(log, "graph.look_failed"));
      if (id === MEMBERS) return graphDue.sweep();
      const did = parseDid(id);
      if (did !== null) await visit(did, signal);
    },
  });
  return async (did) => {
    // The next look finds it.
    // ast-grep-ignore: no-silent-catch
    await started?.enqueue(did).catch(() => undefined);
  };
}
