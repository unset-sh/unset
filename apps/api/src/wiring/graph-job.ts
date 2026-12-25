// The graph job: retries deliveries, takes in what others left in members' inboxes and repairs lists and public copies,
// inside the API (modules/graph/jobs.ts). It is prompted by a space host's callback and by a request that left
// something undone, and looks every few seconds for the members who are due. Here it gets its stores and its queue.
import { createAccessEnded } from "../libs/postgres/access-ended.ts";
import { createEligibility } from "../libs/postgres/eligibility.ts";
import type { GraphVisit } from "../libs/postgres/graph-due.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { type GraphJob, graphJob, type GraphJobDeps } from "../modules/graph/jobs.ts";
import type { JobsWiring } from "./jobs.ts";

type GraphJobStores = Omit<GraphJobDeps<GraphVisit>, "eligibility" | "ended" | "enqueue"> & { readonly pool: Pool };

export function wireGraphJob({ pool, ...stores }: GraphJobStores, jobs: JobsWiring): GraphJob {
  const { job, asked } = graphJob({
    ...stores,
    eligibility: createEligibility(pool),
    ended: createAccessEnded(pool),
    enqueue: (did): Promise<void> | undefined => started?.enqueue(did),
  });
  const started = jobs?.start(job);
  return asked;
}
