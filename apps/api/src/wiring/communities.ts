// Communities on the group host (Atmosphere Groups): founding, the directory, membership, tabs and join forms, the
// community pictures, and the notices their admins and members get. Without the group host's URL or unset's service
// identity, each is absent and the routes answer that communities are off.
import { fetchInTime } from "../shared/change-time.ts";
import { askerNow } from "../shared/identity/asker.ts";
import { memberTurns, type TurnStores } from "./member-turns.ts";
import { savedSession } from "../libs/atproto/oauth/oauth-client.ts";
import { GROUP_SCOPE } from "../libs/atproto/oauth/scopes.ts";
import { createActAsGroup } from "../libs/atproto/group-host/as-group.ts";
import { createGroupDirectory } from "../libs/atproto/group-host/directory.ts";
import { createGroupFounders } from "../libs/atproto/group-host/founders.ts";
import { createGroupAvatars, MAX_GROUP_AVATAR_BYTES } from "../libs/atproto/group-host/group-avatar.ts";
import { createHostedGroups } from "../libs/atproto/group-host/hosted.ts";
import { createJoinForms } from "../libs/atproto/group-host/join-form.ts";
import { createGroupMembership } from "../libs/atproto/group-host/membership.ts";
import { createGroupFounding } from "../libs/atproto/group-host/provision.ts";
import { createGrantRevocation, endedGrantOf } from "../libs/atproto/group-host/revoke.ts";
import { createTabImages } from "../libs/atproto/group-host/tab-images.ts";
import { createTabStore } from "../libs/atproto/group-host/tab-store.ts";
import { createCommunityTabs } from "../libs/atproto/group-host/tabs.ts";
import { type ServiceIdentity, serviceDid } from "../libs/atproto/service-identity.ts";
import { atproto, guardedFetch, libraryFetch, PICTURE_READ_BYTES } from "../libs/egress/index.ts";
import { type CommunityNoticeDeps, createCommunityNotices } from "../modules/communities/notices.ts";
import { parseDid } from "../shared/identity/index.ts";
import { checkedOnTab, checkedRead } from "../modules/image/served.ts";
import { communitySource } from "../modules/preferences/notification-settings/settings.ts";
import { IMAGE_COLLECTION } from "../shared/documents/page-commit.ts";
import { createPageLease } from "../shared/documents/page-lease.ts";
import { createInactiveAccounts } from "../libs/postgres/inactive-accounts.ts";
import { LockNamespace } from "../libs/postgres/lock.ts";
import { warnOnFailure } from "../shared/log/index.ts";
import type { GraphWiring } from "./graph.ts";
import { createUnsavedGrantEnd, endingGrants } from "./group-grant-ends.ts";
import type { Images } from "./images.ts";
import { type MemberNoticeDeps, memberNotices } from "./member-notices.ts";
import type { Stores } from "./stores.ts";

export function wireCommunities(stores: Stores, images: Images, { notificationSettings }: GraphWiring) {
  const { config, serviceIdentity, groupGrants, identity } = stores;
  const tabLease = wireTabLease(stores);
  const url = config.GROUP_HOST_URL;
  const did = url === undefined ? undefined : serviceDid(url);
  const host =
    url === undefined || did === undefined || serviceIdentity === undefined
      ? undefined
      : wireGroupHost(
          stores,
          images,
          notificationSettings,
          { url: new URL(url), did, identity: serviceIdentity },
          tabLease.stillHeld,
        );
  return {
    communityMembership: host?.routes.membership,
    groupFounders: host?.founders,
    routes: {
      ...(host?.routes ?? NO_HOST),
      listedCommunities: (limit: number) => groupGrants.newest(limit),
      memberHandle: identity.handleOf,
      inactiveAmong: createInactiveAccounts(stores.pool).among,
      tabLease,
    },
  };
}

/** Without a host the routes answer that communities are off, and a community's picture is not found. */
const NO_HOST = {
  communityAvatars: undefined,
  communityImages: undefined,
  found: undefined,
  communities: undefined,
  membership: undefined,
  tabs: undefined,
  tabStore: undefined,
  joinForms: undefined,
};

/** What asks the community host, `at` its address, in unset's name or a member's. */
function wireGroupHost(
  stores: Stores,
  { pictureCheck, verdicts, screenedAvatar }: Images,
  notificationSettings: GraphWiring["notificationSettings"],
  at: { readonly url: URL; readonly did: string; readonly identity: ServiceIdentity },
  stillHeld: () => Promise<boolean>,
) {
  const { log, client, pdsCall, guard, groupGrants, groupGrantEnds, memberUser, notificationStore } = stores;
  const host = { ...at, fetch: fetchInTime(libraryFetch(guard)) };
  const files = (maxBytes: number) => guardedFetch(guard, atproto, { timeoutMs: 10_000, maxBytes });
  const hosted = createHostedGroups({ url: at.url, identity: stores.identity });
  const asGroup = createActAsGroup({ ...host, client, pdsCall });
  const endUnsaved = createUnsavedGrantEnd({ log, ends: groupGrantEnds, revoke: createGrantRevocation(client) });
  const membership = endingGrants(createGroupMembership({ ...host, hosted, pdsCall, asGroup, stillHeld }), {
    log,
    ends: groupGrantEnds,
  });
  const notices = createCommunityNotices({
    holders: async (group, limit, after) =>
      (await groupGrants.holdersOf(group, limit, after)).flatMap((held) => parseDid(held) ?? []),
    admits: async (member, group) => {
      const standing = await membership.standing(member, group);
      return standing.ok && standing.value.admits;
    },
    tell: communityTell({ log, memberUser, settings: notificationSettings, store: notificationStore }),
    forget: async (member, group) => {
      const userId = await memberUser(member);
      if (userId === null) return;
      const forgot = await notificationSettings.forget({ did: member, userId }, communitySource(group));
      if (!forgot.ok) throw new Error(`notification settings not changed: ${forgot.reason}`);
    },
  });
  return {
    founders: createGroupFounders(host),
    routes: {
      communityAvatars: checkedRead(
        createGroupAvatars({ ...host, hosted, fileFetch: files(MAX_GROUP_AVATAR_BYTES), avatar: screenedAvatar }),
        pictureCheck,
        verdicts,
        (group) => `at://${group}/org.atgrp.about/self`,
      ),
      communityImages: checkedOnTab(
        createTabImages({ ...host, hosted, pdsCall, asGroup, fileFetch: files(PICTURE_READ_BYTES) }),
        pictureCheck,
        verdicts,
        (group, rkey) => `at://${group}/${IMAGE_COLLECTION}/${rkey}`,
      ),
      found: createGroupFounding({
        ...host,
        client,
        pdsCall,
        scope: GROUP_SCOPE,
        saveGrant: (member, group, session) => groupGrants.forMember(member).set(group, savedSession(session)),
        endGrant: (session) => endUnsaved(endedGrantOf(savedSession(session))),
        log,
      }),
      communities: createGroupDirectory({ ...host, hosted }),
      membership,
      tabs: createCommunityTabs({ ...host, pdsCall }),
      tabStore: createTabStore({ ...host, pdsCall, asGroup, stillHeld }),
      joinForms: createJoinForms({ ...host, asGroup }),
      // The routes pass over a notice's failure, so it is logged here.
      notices: {
        requested: warnOnFailure(log, "community.notice_failed", notices.requested),
        admitted: warnOnFailure(log, "community.notice_failed", notices.admitted),
        left: warnOnFailure(log, "community.notice_failed", notices.left),
      },
    },
  };
}

/**
 * One writer at a time for a community's tab, in every process. The group host takes a tab's writes without a version to
 * compare, so the lock is one that a paused process keeps.
 */
export const wireTabLease = (stores: TurnStores & Pick<Stores, "memberServerLockPool">) =>
  createPageLease(
    // The key names the community, so whoever saves is who asked. All tabs wait on one host, which leaves a place.
    memberTurns(stores)(stores.memberServerLockPool, LockNamespace.pageAudience, { leaves: 1 }, () => {
      const asker = askerNow();
      return asker === undefined ? [] : [asker.did];
    }),
  );

/** What a member's inbox gets from a community. A failure is only logged. */
export function communityTell({ log, ...deps }: MemberNoticeDeps & Pick<Stores, "log">): CommunityNoticeDeps["tell"] {
  const tellMember = memberNotices(deps);
  return async (to, reason, group, topic) => {
    try {
      await tellMember(to, { reason, community: group, ...(topic === undefined ? {} : { topic }) });
    } catch {
      log.warn("communities.tell_failed", { reason });
    }
  };
}

export type Communities = ReturnType<typeof wireCommunities>;
