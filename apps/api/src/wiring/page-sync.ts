// The graph worker's page sync (server/jobs/page-sync.ts) over the real stores: the queue, the page's lock, and the level
// both permission stores hold.
import type { Did } from "../domains/identity/index.ts";
import { createProfileLevels, createStandings } from "../libs/postgres/authorizer.ts";
import type { PageChanges } from "../libs/postgres/page-changes.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { type PageSyncPorts, syncPage } from "../server/jobs/page-sync.ts";
import type { Logger } from "../shared/log/index.ts";
import type { AuthzWiring } from "./authz.ts";
import type { PageCards } from "./page-cards.ts";

type PageSyncDeps = {
  readonly log: Logger;
  readonly pool: Pool;
  readonly pageChanges: PageChanges;
  readonly pages: Pick<PageCards["pages"], "sync">;
  readonly pageLease: Pick<PageCards["pageLease"], "held" | "run">;
  readonly moveCards: PageCards["moveCards"];
  readonly repair: AuthzWiring["queued"]["repair"];
};

export function wirePageSync({
  log,
  pool,
  pageChanges,
  pages,
  pageLease,
  moveCards,
  repair,
}: PageSyncDeps): Pick<PageSyncPorts, "take" | "done" | "later" | "sweep" | "sync"> {
  const standings = createStandings(pool);
  const levels = createProfileLevels(pool);
  return {
    take: pageChanges.take,
    done: pageChanges.done,
    later: pageChanges.later,
    sweep: pageChanges.sweep,
    sync: syncPage({
      // The index queues every page it sees change, and someone who never signed in here has no level to keep.
      repair: async (did: Did) => (await standings([did])).get(did) !== "outsider" && (await repair(did)) !== "erased",
      sync: (did) => pages.sync(did),
      rehome: moveCards,
      close: (did) => levels.closeUnread(did),
      locked: (did, work) =>
        pageLease.run(did, async () => {
          const value = await work();
          if (!pageLease.held()) throw new Error("page lock lost");
          return value;
        }),
      failed: () => log.warn("page.rehome_failed"),
    }),
  };
}
