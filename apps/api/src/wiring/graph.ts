// Follows, friendships and requests over the members' own spaces; the space host decides who reads what. The requests
// and the graph job (./graph-job.ts) run it with the same ports, each with its own connections for the member's lock.
import { createAudiencePages } from "../libs/atproto/audience-pages.ts";
import {
  createForeignSpaceWrites,
  createMemberLists,
  createPrivateRecords,
  createPublicRecords,
  createSpaceCheck,
  newRecordKey,
} from "../libs/atproto/pds/space-repo.ts";
import { underLease } from "../libs/atproto/pds/pds-call.ts";
import type { PdsCall } from "../libs/atproto/pds/repo-record.ts";
import { createSpaceReader, onePerCall, type SpaceReaderOptions } from "../libs/atproto/space-reader.ts";
import { libraryFetch } from "../libs/egress/index.ts";
import { createAccessEnded } from "../libs/postgres/access-ended.ts";
import { createGraphDue } from "../libs/postgres/graph-due.ts";
import { LockNamespace } from "../libs/postgres/lock.ts";
import { createInactiveAccounts } from "../libs/postgres/inactive-accounts.ts";
import { createKnownAccounts } from "../libs/postgres/known-accounts.ts";
import type { Did } from "../shared/identity/index.ts";
import { createGraph } from "../modules/graph/graph.ts";
import { createPageLease } from "../shared/documents/page-lease.ts";
import { eachInChangeTime, fetchInTime } from "../shared/change-time.ts";
import { memberTurns } from "./member-turns.ts";
import { LATER_MS } from "../shared/ingestion/notice-limit.ts";
import { createSpaceNotify, watchedSpace } from "../shared/ingestion/space-notify.ts";
import { createPreferences, publishedPreferences } from "../modules/preferences/preferences.ts";
import { UNNOTIFIED_SWEEP_MS } from "../modules/graph/graph-visit.ts";
import type { GraphJob, GraphJobPorts } from "../modules/graph/jobs.ts";
import { wireGraphJob } from "./graph-job.ts";
import type { JobsWiring } from "./jobs.ts";
import { type MemberNoticeDeps, memberNotices } from "./member-notices.ts";
import { createNotificationChoices } from "../libs/postgres/notification-choices.ts";
import { createNotificationSettings } from "../modules/preferences/notification-settings/settings.ts";
import { PRIVATE_SPACE } from "../libs/atproto/oauth/scopes.ts";
import { memberPreferencesRecord } from "./preferences-record.ts";
import { type Logger, warnOf, warnOnFailure } from "../shared/log/index.ts";
import { timedStep } from "../shared/log/steps.ts";
import type { ChatAccounts } from "./chat-accounts.ts";
import { spaceNotices } from "./space-notices.ts";
import type { Stores } from "./stores.ts";

/**
 * Whether friendships are also kept in the records other apps read. Off until docs/decisions/0034 is accepted, because
 * records in members' repos are a promise to other apps. Once it was on it stays on: off, what they say is not read.
 */
const PORTABLE_FRIENDSHIPS = false;

/** A member's spaces and public repo, as follows and friendships write them. */
export const memberSpaces = (pdsCall: PdsCall, log: Pick<Logger, "warn">) => ({
  own: createPrivateRecords(pdsCall),
  published: createPublicRecords(pdsCall),
  foreign: createForeignSpaceWrites(pdsCall),
  members: createMemberLists(pdsCall, log),
});

export function wireGraph(deps: GraphDeps, chatBlocks: ChatAccounts["chatBlocks"], jobs: JobsWiring) {
  const {
    config,
    log,
    pool,
    graphLockPool,
    memberServerLockPool,
    pdsCall,
    guard,
    notificationStore,
    memberUser,
    identity,
    publicProfiles,
  } = deps;
  const spaces = memberSpaces(pdsCall, log);
  const turns = memberTurns(deps);
  const spaceFetch = fetchInTime(libraryFetch(guard));
  const spaceNotify =
    config.SPACE_NOTIFY_KEY === undefined
      ? undefined
      : createSpaceNotify(
          new Uint8Array(Buffer.from(config.SPACE_NOTIFY_KEY.reveal())),
          new URL(config.WEB_ORIGIN).origin,
        );
  const graphDue = createGraphDue(pool);
  const knownAccounts = createKnownAccounts(pool);
  let prompt: GraphJob["prompt"] = () => Promise.resolve();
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
  const readerOptions: SpaceReaderOptions = {
    pdsCall,
    fetch: (input, init) => timedStep("space-fetch", () => spaceFetch(input, init)),
    identity,
    ...(spaceNotify === undefined
      ? {}
      : {
          notify: spaceNotify.registration,
          unconfirmed: (did, space) => {
            if (watchedSpace(space)?.kind === "inbox")
              void graphDue.within(did, UNNOTIFIED_SWEEP_MS).catch(warnOf(log, "graph.requeue_failed"));
          },
        }),
  };
  const spaceReader = onePerCall(readerOptions);
  // Not on graphLockPool: work there may hold all of its connections while its notices ask for this lock.
  const preferencesRecord = memberPreferencesRecord(pdsCall, turns, memberServerLockPool);
  // Which senders' notifications the member wants shown and counted, from their private space, as last read.
  const notificationSettings = createNotificationSettings({
    ...preferencesRecord,
    choices: createNotificationChoices(pool),
    watch: warnOnFailure(log, "notification.settings_watch_failed", async (did) => {
      await spaceReader.watch(did, `at:space/${did}/${PRIVATE_SPACE}/self`);
    }),
    now: () => new Date().toISOString(),
  });
  const ports: GraphJobPorts = {
    ...spaces,
    reader: spaceReader,
    ended: createAccessEnded(pool),
    hasProfile: (did) => publicProfiles.hasProfile(did),
    knownHere: (did) => knownAccounts.knownHere(did),
    active: warnOnFailure(log, "graph.account_check_failed", createInactiveAccounts(pool).active),
    ...graphNotices({ log, memberUser, identity, settings: notificationSettings, store: notificationStore }),
    pending: warnOnFailure(log, "graph.pending_failed", changed),
    ahead,
    portable: PORTABLE_FRIENDSHIPS,
    newKey: newRecordKey,
    now: () => new Date().toISOString(),
  };
  // One change at a time to whom a member follows, admits or blocks, in every process. Only
  // the member's own records refuse a write that comes late (`createPrivateRecords`), so the lock is one that a paused
  // process keeps.
  const lease = createPageLease(turns(graphLockPool, LockNamespace.graph, { leaves: 1, removalsLeave: 0 }));
  const leasedCall = underLease(pdsCall, lease);
  const requests = createGraph({
    ...ports,
    ...memberSpaces(leasedCall, log),
    serialize: (did, work, about) => lease.run(did, work, undefined, about),
    isElsewhere: turns.isElsewhere,
    // Letting someone write again asks as that change is made, as each write to a member's server does. A newer block
    // waits for the member's list in chat and closes it after (./chat-accounts.ts).
    chat: (me, other, on) => chatBlocks.keep(me, other, on, on ? undefined : lease.stillHeld),
  });
  // One change may take several turns, which share its time.
  const graph = eachInChangeTime(requests);
  const job = wireGraphJob(
    {
      log,
      pool,
      graphDue,
      notified: spaceNotify !== undefined,
      ports: (lease) => ({
        ...ports,
        ...memberSpaces(underLease(pdsCall, lease), log),
        chat: (me, other, on) => chatBlocks.keep(me, other, on, () => lease.stillHeld(me)),
      }),
      // It leaves a place to the members' own changes, and one more to those whose server is ours.
      hold: turns(memberServerLockPool, LockNamespace.graph, { leaves: 1, job: true }),
      memberUser,
      pdsOf: (did) => identity.pdsOf(did),
      checkSpaces: createSpaceCheck(pdsCall, (did, type) =>
        spaceNotices(memberUser, notificationStore)(did, type, "limited").catch(warnOf(log, "pds.space_untold")),
      ),
    },
    jobs,
  );
  ({ prompt } = job);
  const { store: preferencesStore, serialize } = preferencesRecord;
  const memberPreferences = createPreferences(preferencesStore, serialize, ports.now);
  // Always the graph lock first. The save stops when it loses either: a publisher may have begun by then.
  const publicPreferences = createPreferences(
    preferencesStore,
    (did, work) => lease.run(did, () => serialize(did, work, lease.stillHeld)),
    ports.now,
  );
  // Only `graph` puts anyone on a list: it records that first, and checks the list after.
  const { add: _admits, ...listsOnly } = spaces.members;
  return {
    memberLists: listsOnly,
    spaceNotify,
    spaceReader,
    notificationSettings,
    graph,
    graphOldestS: job.oldestS,
    routes: {
      ...(spaceNotify === undefined ? {} : { spaceNotify }),
      graphChanged: (did: Did) => job.told(did, 0),
      graphChangedLater: (did: Did) => job.told(did, LATER_MS),
      settingsChanged: async (did: Did) => {
        const userId = await memberUser(did);
        if (userId !== null) await notificationSettings.changedElsewhere(userId);
      },
      graph,
      audiencePages: createAudiencePages(() => createSpaceReader(readerOptions)),
      // One that publishes is a save and what follows from it, in one time.
      preferences: eachInChangeTime(publishedPreferences(memberPreferences, publicPreferences, graph.publish, ahead)),
    },
  };
}

/** The entries follows and friendships put in another member's notification list, and take back. */
export function graphNotices({ log, memberUser, identity, settings, store }: GraphNoticeDeps): GraphNotices {
  const tellMember = memberNotices({ memberUser, settings, store });
  return {
    // A pointer in the other member's notification list to the actor's DID; the list names them (modules/notifications).
    // The event, when it is named, is told of once and taken back alone.
    tell: warnOnFailure(log, "graph.tell_failed", (to, reason, about, sourceKey) =>
      // A did:web longer than a topic may be is in `about` alone.
      tellMember(to, {
        reason,
        about,
        ...(about.length <= 64 ? { topic: about } : {}),
        ...(sourceKey === undefined ? {} : { sourceKey }),
      }),
    ),
    untell: warnOnFailure(log, "graph.untell_failed", async (to, reason, about, what) => {
      const userId = await memberUser(to);
      if (userId === null) return;
      const verdict = await identity.handleOf(about);
      const topics = verdict.status === "verified" ? [verdict.handle, about] : [about];
      await store.retract(userId, reason, about, topics, what);
    }),
  };
}

type GraphNoticeDeps = MemberNoticeDeps & {
  readonly log: Stores["log"];
  readonly identity: Pick<Stores["identity"], "handleOf">;
  readonly store: Pick<Stores["notificationStore"], "insertUnder" | "retract">;
};
type GraphNotices = Required<Pick<Parameters<typeof createGraph>[0], "tell" | "untell">>;

type GraphDeps = Pick<
  Stores,
  | "config"
  | "log"
  | "pool"
  | "graphLockPool"
  | "memberServerLockPool"
  | "pdsCall"
  | "guard"
  | "notificationStore"
  | "memberUser"
  | "identity"
  | "publicProfiles"
>;
export type GraphWiring = ReturnType<typeof wireGraph>;
