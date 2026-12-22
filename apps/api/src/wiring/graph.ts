// Follows, friendships and requests over the members' own spaces; the space host decides who reads what. The requests
// and the graph job (./graph-job.ts) run it with the same ports, each with its own connections for the member's lock.
import { createAudiencePages } from "../libs/atproto/audience-pages.ts";
import {
  createForeignSpaceWrites,
  createMemberLists,
  createPrivateRecord,
  createPrivateRecords,
  createPublicRecords,
  newRecordKey,
} from "../libs/atproto/pds/space-repo.ts";
import { createSpaceReader } from "../libs/atproto/space-reader.ts";
import { libraryFetch } from "../libs/egress/index.ts";
import { createGraphDue } from "../libs/postgres/graph-due.ts";
import { LockNamespace, withAdvisoryLock } from "../libs/postgres/lock.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { createMembers } from "../libs/postgres/members.ts";
import type { Did } from "../domains/identity/index.ts";
import { createGraph } from "../domains/graph/graph.ts";
import { createSpaceNotify, watchedSpace } from "../domains/graph/space-notify.ts";
import { notify } from "../domains/notifications/notifications.ts";
import {
  createPreferences,
  lockedPreferences,
  PREFERENCES_COLLECTION,
  PREFERENCES_KEY,
} from "../domains/profile/preferences.ts";
import { UNNOTIFIED_SWEEP_MS } from "../server/jobs/graph-visit.ts";
import { type GraphPrompt, wireGraphJob } from "./graph-job.ts";
import type { JobsWiring } from "./jobs.ts";
import { memberNotificationSettings } from "./notification-settings.ts";
import { warnOf, warnOnFailure } from "../shared/log/index.ts";
import { timedStep } from "../shared/log/steps.ts";
import type { ChatAccounts } from "./chat-accounts.ts";
import type { Stores } from "./stores.ts";

export function wireGraph(deps: GraphDeps, chatBlocks: ChatAccounts["chatBlocks"], jobs: JobsWiring) {
  const {
    config,
    log,
    pool,
    graphLockPool,
    graphJobLockPool,
    pdsCall,
    guard,
    plcUrl,
    valkey,
    notificationStore,
    memberUser,
    handles,
  } = deps;
  const memberLists = createMemberLists(pdsCall, log);
  const spaceFetch = libraryFetch(guard, plcUrl);
  const spaceNotify =
    config.SPACE_NOTIFY_KEY === undefined
      ? undefined
      : createSpaceNotify(
          new Uint8Array(Buffer.from(config.SPACE_NOTIFY_KEY.reveal())),
          new URL(config.WEB_ORIGIN).origin,
        );
  const graphDue = createGraphDue(pool);
  let prompt: GraphPrompt = () => Promise.resolve();
  /** Has the member visited now: remembered first, then the job is told. */
  const changed = async (did: Did): Promise<void> => {
    await graphDue.changed(did);
    await prompt(did);
  };
  /** Has the member visited in a minute, in case what the caller starts now is cut off; the answer takes that back. */
  const ahead = warnOnFailure(log, "graph.pending_failed", async (did: Did) => {
    const asked = await graphDue.ahead(did);
    return warnOnFailure(log, "graph.requeue_failed", async () => {
      if (asked !== null) await graphDue.finished(asked);
    });
  });
  const spaceReader = createSpaceReader({
    pdsCall,
    fetch: (input, init) => timedStep("space-fetch", () => spaceFetch(input, init)),
    plcUrl,
    ...(spaceNotify === undefined
      ? {}
      : {
          notify: spaceNotify.registration,
          unconfirmed: (did, space) => {
            if (watchedSpace(space)?.kind === "inbox")
              void graphDue.within(did, UNNOTIFIED_SWEEP_MS).catch(warnOf(log, "graph.requeue_failed"));
          },
        }),
  });
  // Which senders' notifications the member wants shown and counted, from their private space; delivery reads the
  // copy, which every copy of the API shares.
  const notificationSettings = memberNotificationSettings(pdsCall, valkey, { pool: graphLockPool, log }, spaceReader);
  const ports = (locks: Pool): Parameters<typeof createGraph>[0] => ({
    serialize: (did, fn) => withAdvisoryLock({ pool: locks, log }, LockNamespace.graph, did, fn, { keepAlive: true }),
    own: createPrivateRecords(pdsCall),
    published: createPublicRecords(pdsCall),
    foreign: createForeignSpaceWrites(pdsCall),
    members: memberLists,
    reader: spaceReader,
    isMember: (did) => createMembers(pool).has(did),
    ...graphNotices({ log, memberUser, handles, settings: notificationSettings, store: notificationStore }),
    pending: warnOnFailure(log, "graph.pending_failed", changed),
    ahead,
    newKey: newRecordKey,
    now: () => new Date().toISOString(),
  });
  const graph = createGraph({ ...ports(graphLockPool), chat: (me, other, on) => chatBlocks.keep(me, other, on) });
  const jobGraph = createGraph(ports(graphJobLockPool));
  prompt = wireGraphJob(
    {
      log,
      pool,
      graphDue,
      notified: spaceNotify !== undefined,
      reconcile: (did, place) => jobGraph.reconcile(did, place),
    },
    jobs,
  );
  const memberPreferences = createPreferences(
    createPrivateRecord(pdsCall, PREFERENCES_COLLECTION, PREFERENCES_KEY),
    () => new Date().toISOString(),
  );
  return {
    memberLists,
    spaceNotify,
    spaceReader,
    notificationSettings,
    graph,
    routes: {
      ...(spaceNotify === undefined ? {} : { spaceNotify }),
      graphChanged: changed,
      settingsChanged: (did: Did) => notificationSettings.changedElsewhere(did),
      graph,
      audiencePages: createAudiencePages(spaceReader),
      preferences: lockedPreferences(
        memberPreferences,
        (did, fn) => withAdvisoryLock({ pool: graphLockPool, log }, LockNamespace.graph, did, fn),
        graph.publish,
        ahead,
      ),
    },
  };
}

/** The entries follows and friendships put in another member's notification list, and take back. */
export function graphNotices({ log, memberUser, handles, settings, store }: GraphNoticeDeps): GraphNotices {
  return {
    // A pointer in the other member's notification list, named by the actor's verified handle (else their DID).
    tell: async (to, reason, about) => {
      try {
        const userId = await memberUser(to);
        if (userId === null) return;
        const verdict = await handles.verifyHandle(about);
        const topic = verdict.status === "verified" && verdict.handle.length <= 64 ? verdict.handle : about;
        await notify(
          // One entry per reason and account a day, however often they follow, unfollow and follow again.
          {
            insert: async (notification) => {
              const choice = await settings.choose(to, notification);
              if (!choice.show) return;
              await store.insertUnder(userId, { ...notification, counted: choice.badge }, 1, 24);
            },
          },
          { reason, topic, about },
        );
      } catch {
        log.warn("graph.tell_failed", { reason });
      }
    },
    untell: warnOnFailure(log, "graph.untell_failed", async (to, reason, about) => {
      const userId = await memberUser(to);
      if (userId === null) return;
      const verdict = await handles.verifyHandle(about);
      await store.retract(userId, reason, about, verdict.status === "verified" ? [verdict.handle, about] : [about]);
    }),
  };
}

type GraphNoticeDeps = Pick<Stores, "log" | "memberUser"> & {
  readonly handles: Pick<Stores["handles"], "verifyHandle">;
  readonly settings: Pick<ReturnType<typeof memberNotificationSettings>, "choose">;
  readonly store: Pick<Stores["notificationStore"], "insertUnder" | "retract">;
};
type GraphNotices = Required<Pick<Parameters<typeof createGraph>[0], "tell" | "untell">>;

type GraphDeps = Pick<
  Stores,
  | "config"
  | "log"
  | "pool"
  | "graphLockPool"
  | "graphJobLockPool"
  | "pdsCall"
  | "guard"
  | "plcUrl"
  | "valkey"
  | "notificationStore"
  | "memberUser"
  | "handles"
>;
export type GraphWiring = ReturnType<typeof wireGraph>;
