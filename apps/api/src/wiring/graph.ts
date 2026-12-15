// Follows, friendships and requests over the members' own spaces; the space host decides who reads what. The API and
// the graph worker (graph-worker.ts) build the graph here, so both run it with the same ports.
import { createAudiencePages } from "../adapters/atproto/audience-pages.ts";
import {
  createForeignSpaceWrites,
  createMemberLists,
  createPrivateRecord,
  createPrivateRecords,
  createPublicRecords,
  newRecordKey,
} from "../adapters/atproto/pds/space-repo.ts";
import { createSpaceReader } from "../adapters/atproto/space-reader.ts";
import { libraryFetch } from "../adapters/egress/index.ts";
import { createGraphDue } from "../adapters/postgres/graph-due.ts";
import { LockNamespace, withAdvisoryLock } from "../adapters/postgres/lock.ts";
import { createMembers } from "../adapters/postgres/members.ts";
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
import { UNNOTIFIED_SWEEP_MS } from "../server/graph-worker.ts";
import { memberNotificationSettings } from "../server/notification-settings.ts";
import { warnOf, warnOnFailure } from "../shared/log/index.ts";
import { timedStep } from "../shared/log/steps.ts";
import type { ChatAccounts } from "./chat-accounts.ts";
import type { Stores } from "./stores.ts";

export function wireGraph(deps: GraphDeps) {
  const { config, log, pool, graphLockPool, pdsCall, guard, plcUrl, valkey, notificationStore, memberUser, handles } =
    deps;
  const { chatBlocks } = deps;
  const memberLists = createMemberLists(pdsCall);
  const spaceFetch = libraryFetch(guard, plcUrl);
  const spaceNotify =
    config.SPACE_NOTIFY_KEY === undefined
      ? undefined
      : createSpaceNotify(
          new Uint8Array(Buffer.from(config.SPACE_NOTIFY_KEY.reveal())),
          new URL(config.WEB_ORIGIN).origin,
        );
  const graphDue = createGraphDue(pool);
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
              void graphDue.later(did, 0, UNNOTIFIED_SWEEP_MS).catch(warnOf(log, "graph.requeue_failed"));
          },
        }),
  });
  // Which senders' notifications the member wants shown and counted, from their private space; delivery reads the
  // copy. The cache Valkey is shared, so a save through the API reaches the graph worker's delivery at once.
  const notificationSettings = memberNotificationSettings(pdsCall, valkey, { pool: graphLockPool, log }, spaceReader);
  const graph = createGraph({
    serialize: (did, fn) =>
      withAdvisoryLock({ pool: graphLockPool, log }, LockNamespace.graph, did, fn, { keepAlive: true }),
    own: createPrivateRecords(pdsCall),
    published: createPublicRecords(pdsCall),
    foreign: createForeignSpaceWrites(pdsCall),
    members: memberLists,
    reader: spaceReader,
    isMember: (did) => createMembers(pool).has(did),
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
              const choice = await notificationSettings.choose(to, notification);
              if (!choice.show) return;
              await notificationStore.insertUnder(userId, { ...notification, counted: choice.badge }, 1, 24);
            },
          },
          { reason, topic },
        );
      } catch {
        log.warn("graph.tell_failed", { reason });
      }
    },
    untell: warnOnFailure(log, "graph.untell_failed", async (to, reason, about) => {
      const userId = await memberUser(to);
      if (userId === null) return;
      const verdict = await handles.verifyHandle(about);
      await notificationStore.retract(
        userId,
        reason,
        verdict.status === "verified" ? [verdict.handle, about] : [about],
      );
    }),
    ...(chatBlocks === undefined ? {} : { chat: (me: Did, other: Did, on: boolean) => chatBlocks.keep(me, other, on) }),
    pending: warnOnFailure(log, "graph.pending_failed", graphDue.changed),
    newKey: newRecordKey,
    now: () => new Date().toISOString(),
  });
  const memberPreferences = createPreferences(
    createPrivateRecord(pdsCall, PREFERENCES_COLLECTION, PREFERENCES_KEY),
    () => new Date().toISOString(),
  );
  return {
    memberLists,
    spaceNotify,
    graphDue,
    spaceReader,
    notificationSettings,
    graph,
    routes: {
      ...(spaceNotify === undefined ? {} : { spaceNotify }),
      graphChanged: graphDue.changed,
      settingsChanged: (did: Did) => notificationSettings.changedElsewhere(did),
      graph,
      audiencePages: createAudiencePages(spaceReader),
      preferences: lockedPreferences(
        memberPreferences,
        (did, fn) => withAdvisoryLock({ pool: graphLockPool, log }, LockNamespace.graph, did, fn),
        graph.publish,
      ),
    },
  };
}

type GraphDeps = Pick<
  Stores,
  | "config"
  | "log"
  | "pool"
  | "graphLockPool"
  | "pdsCall"
  | "guard"
  | "plcUrl"
  | "valkey"
  | "notificationStore"
  | "memberUser"
  | "handles"
> & { readonly chatBlocks?: ChatAccounts["chatBlocks"] };
export type GraphWiring = ReturnType<typeof wireGraph>;
