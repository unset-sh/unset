// Has the records nobody is shown yet confirmed by their members' own PDSes: Tap sent them after a newer delete, and they
// may be deleted. For an API without the login of role `indexer`, which compares nothing else: it asks the PDS and says
// what that has, and appview.settle_unconfirmed shows or deletes the record. The database takes the API's word for it. A
// PDS that does not answer is asked again later, and until then the record stays away.
import type { ComparisonDue } from "../postgres/comparison-due.ts";
import type { PublicRepos } from "../atproto/pds/page-store.ts";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import { AT_ONCE, confirmWaiting, DUE, LOOK, type Looks, RUN_MS, serverTurns } from "./index-reads.ts";
import type { Jobs } from "../valkey/jobs.ts";

type ConfirmationDeps = {
  readonly log: Logger;
  readonly due: ComparisonDue;
  readonly publicRepos: PublicRepos;
  /** Whether Tap listens to the server the account is on now. Of one elsewhere nothing is confirmed. */
  readonly covered: (did: Did) => Promise<boolean>;
  /** The hosts of our own PDS (`serverTurns`). */
  readonly ownHosts: readonly string[];
  /** Has a member's page looked at. */
  readonly doubt: (did: Did) => Promise<void>;
  readonly looks: Looks;
};

export function startIndexConfirmation(deps: ConfirmationDeps, jobs: Jobs | undefined): void {
  const { due, publicRepos, covered, ownHosts } = deps;
  async function confirm(did: Did, signal: AbortSignal): Promise<void> {
    const limit = { signal, until: performance.now() + RUN_MS };
    const version = await due.version(did, limit);
    if (version === undefined || !(await covered(did))) return;
    const asked = await confirmWaiting(deps, did, version, limit);
    if (asked !== "none") await due.settle(did, version, limit, asked === "some");
  }

  const inTurn = serverTurns(publicRepos, ownHosts, async (did) => started?.enqueue(did));
  const started = jobs?.start({
    name: "index-confirm",
    timeoutMs: RUN_MS,
    concurrency: AT_ONCE,
    sweeps: [{ id: DUE, ...deps.looks }],
    run: async (id, signal) => {
      signal.throwIfAborted();
      if (id !== DUE) {
        const did = parseDid(id);
        if (did !== null) await inTurn(did, signal, () => confirm(did, signal));
        return;
      }
      for (const did of await due.claim(LOOK, { signal, until: performance.now() + RUN_MS })) {
        signal.throwIfAborted();
        await started?.enqueue(did);
      }
    },
  });
}
