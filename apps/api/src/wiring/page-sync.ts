// The graph worker's page sync (server/jobs/page-sync.ts) over the real stores: the queue, the page's lock, and the level
// both permission stores hold.
import { createProfileLevels, createStandings, ERASED } from "../libs/postgres/authorizer.ts";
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
      whose: async (did) => {
        if ((await standings([did])).get(did) === "outsider") return "outsider";
        return (await levels.held(did))?.from === ERASED ? "erased" : "member";
      },
      repair,
      sync: async (did) => {
        const synced = await pages.sync(did);
        if (synced) await pageChanges.read(did);
        return synced;
      },
      rehome: moveCards,
      close: async (did) => (await pageChanges.unread(did)) && (await levels.closeUnread(did)),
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
