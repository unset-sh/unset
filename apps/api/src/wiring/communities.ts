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
import { serviceDid } from "../libs/atproto/service-identity.ts";
import { atproto, guardedFetch, libraryFetch } from "../libs/egress/index.ts";
import {
  type CommunityNoticeDeps,
  type CommunityNotices,
  createCommunityNotices,
} from "../modules/communities/notices.ts";
import { parseDid } from "../shared/identity/index.ts";
import { MAX_FILE_BYTES } from "../shared/records/image.ts";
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

export function wireCommunities(
  stores: Stores,
  { pictureCheck, verdicts, screenedAvatar }: Images,
  { notificationSettings }: GraphWiring,
) {
  const { config, log, client, pdsCall, guard, serviceIdentity, groupGrants, groupGrantEnds } = stores;
  const { memberUser, notificationStore, identity } = stores;
  const groupHostDid = config.GROUP_HOST_URL === undefined ? undefined : serviceDid(config.GROUP_HOST_URL);
  const hostFetch = fetchInTime(libraryFetch(guard));
  const tabLease = wireTabLease(stores);
  const hosted =
    config.GROUP_HOST_URL === undefined
      ? undefined
      : createHostedGroups({ url: new URL(config.GROUP_HOST_URL), identity });
  const endUnsaved = createUnsavedGrantEnd({ log, ends: groupGrantEnds, revoke: createGrantRevocation(client) });
  const foundCommunity =
    config.GROUP_HOST_URL === undefined || groupHostDid === undefined || serviceIdentity === undefined
      ? undefined
      : createGroupFounding({
          url: new URL(config.GROUP_HOST_URL),
          did: groupHostDid,
          identity: serviceIdentity,
          client,
          pdsCall,
          scope: GROUP_SCOPE,
          saveGrant: (member, group, session) => groupGrants.forMember(member).set(group, savedSession(session)),
          endGrant: (session) => endUnsaved(endedGrantOf(savedSession(session))),
          fetch: hostFetch,
          log,
        });
  const communityDirectory =
    config.GROUP_HOST_URL === undefined ||
    groupHostDid === undefined ||
    hosted === undefined ||
    serviceIdentity === undefined
      ? undefined
      : createGroupDirectory({
          url: new URL(config.GROUP_HOST_URL),
          did: groupHostDid,
          hosted,
          identity: serviceIdentity,
          fetch: hostFetch,
        });
  const actAsGroup =
    config.GROUP_HOST_URL === undefined || groupHostDid === undefined
      ? undefined
      : createActAsGroup({
          url: new URL(config.GROUP_HOST_URL),
          did: groupHostDid,
          client,
          pdsCall,
          fetch: hostFetch,
        });
  const communityMembership =
    config.GROUP_HOST_URL === undefined ||
    groupHostDid === undefined ||
    hosted === undefined ||
    actAsGroup === undefined
      ? undefined
      : endingGrants(
          createGroupMembership({
            url: new URL(config.GROUP_HOST_URL),
            did: groupHostDid,
            hosted,
            pdsCall,
            asGroup: actAsGroup,
            fetch: hostFetch,
            stillHeld: tabLease.stillHeld,
          }),
          { log, ends: groupGrantEnds },
        );
  const communityTabs =
    config.GROUP_HOST_URL === undefined || groupHostDid === undefined || serviceIdentity === undefined
      ? undefined
      : createCommunityTabs({
          url: new URL(config.GROUP_HOST_URL),
          did: groupHostDid,
          identity: serviceIdentity,
          pdsCall,
          fetch: hostFetch,
        });
  const communityTabStore =
    config.GROUP_HOST_URL === undefined || groupHostDid === undefined || actAsGroup === undefined
      ? undefined
      : createTabStore({
          url: new URL(config.GROUP_HOST_URL),
          did: groupHostDid,
          pdsCall,
          fetch: hostFetch,
          asGroup: actAsGroup,
          stillHeld: tabLease.stillHeld,
        });
  const communityJoinForms =
    config.GROUP_HOST_URL === undefined ||
    groupHostDid === undefined ||
    serviceIdentity === undefined ||
    actAsGroup === undefined
      ? undefined
      : createJoinForms({
          url: new URL(config.GROUP_HOST_URL),
          did: groupHostDid,
          identity: serviceIdentity,
          fetch: hostFetch,
          asGroup: actAsGroup,
        });
  const communityImages =
    config.GROUP_HOST_URL === undefined ||
    groupHostDid === undefined ||
    hosted === undefined ||
    serviceIdentity === undefined ||
    actAsGroup === undefined
      ? undefined
      : createTabImages({
          url: new URL(config.GROUP_HOST_URL),
          did: groupHostDid,
          hosted,
          identity: serviceIdentity,
          pdsCall,
          asGroup: actAsGroup,
          fetch: hostFetch,
          fileFetch: guardedFetch(guard, atproto, { timeoutMs: 10_000, maxBytes: MAX_FILE_BYTES }),
        });
  const communityAvatars =
    config.GROUP_HOST_URL === undefined ||
    groupHostDid === undefined ||
    hosted === undefined ||
    serviceIdentity === undefined
      ? undefined
      : createGroupAvatars({
          url: new URL(config.GROUP_HOST_URL),
          did: groupHostDid,
          hosted,
          identity: serviceIdentity,
          fetch: hostFetch,
          fileFetch: guardedFetch(guard, atproto, { timeoutMs: 10_000, maxBytes: MAX_GROUP_AVATAR_BYTES }),
          avatar: screenedAvatar,
        });
  /** Community notices whose failures, which the routes pass over, are logged. */
  const warnedNotices = (ports: Parameters<typeof createCommunityNotices>[0]): CommunityNotices => {
    const notices = createCommunityNotices(ports);
    return {
      requested: warnOnFailure(log, "community.notice_failed", notices.requested),
      admitted: warnOnFailure(log, "community.notice_failed", notices.admitted),
      left: warnOnFailure(log, "community.notice_failed", notices.left),
    };
  };
  const communityNotices =
    communityMembership === undefined
      ? undefined
      : warnedNotices({
          holders: async (group, limit, after) =>
            (await groupGrants.holdersOf(group, limit, after)).flatMap((held) => parseDid(held) ?? []),
          admits: async (member, group) => {
            const standing = await communityMembership.standing(member, group);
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
    communityMembership,
    groupFounders:
      config.GROUP_HOST_URL === undefined || groupHostDid === undefined || serviceIdentity === undefined
        ? undefined
        : createGroupFounders({
            url: new URL(config.GROUP_HOST_URL),
            did: groupHostDid,
            identity: serviceIdentity,
            fetch: hostFetch,
          }),
    routes: {
      ...(communityAvatars === undefined
        ? {}
        : {
            communityAvatars: checkedRead(
              communityAvatars,
              pictureCheck,
              verdicts,
              (group) => `at://${group}/org.atgrp.about/self`,
            ),
          }),
      ...(communityImages === undefined
        ? {}
        : {
            communityImages: checkedOnTab(
              communityImages,
              pictureCheck,
              verdicts,
              (group, rkey) => `at://${group}/${IMAGE_COLLECTION}/${rkey}`,
            ),
          }),
      found: foundCommunity,
      communities: communityDirectory,
      listedCommunities: (limit: number) => groupGrants.newest(limit),
      membership: communityMembership,
      memberHandle: identity.handleOf,
      inactiveAmong: createInactiveAccounts(stores.pool).among,
      tabs: communityTabs,
      tabStore: communityTabStore,
      tabLease,
      joinForms: communityJoinForms,
      ...(communityNotices === undefined ? {} : { notices: communityNotices }),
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
