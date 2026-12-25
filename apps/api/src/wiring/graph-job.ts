// The graph job's stores and queue (modules/graph/jobs.ts).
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
    enqueue: async (did): Promise<void> => started?.enqueue(did),
  });
  const started = jobs?.start(job);
  return asked;
}
