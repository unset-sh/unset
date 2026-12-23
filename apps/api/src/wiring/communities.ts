// Communities on the group host (Atmosphere Groups): founding, the directory, membership, tabs and join forms, the
// community pictures, and the notices their admins and members get. Without the group host's URL or unset's service
// identity, each is absent and the routes answer that communities are off.
import { savedSession } from "../libs/atproto/oauth/oauth-client.ts";
import { GROUP_SCOPE } from "../libs/atproto/oauth/scopes.ts";
import { createActAsGroup } from "../libs/atproto/group-host/as-group.ts";
import { createGroupDirectory } from "../libs/atproto/group-host/directory.ts";
import { createGroupAvatars, MAX_GROUP_AVATAR_BYTES } from "../libs/atproto/group-host/group-avatar.ts";
import { createJoinForms } from "../libs/atproto/group-host/join-form.ts";
import { createGroupMembership } from "../libs/atproto/group-host/membership.ts";
import { createGroupFounding } from "../libs/atproto/group-host/provision.ts";
import { createTabImages } from "../libs/atproto/group-host/tab-images.ts";
import { createTabStore } from "../libs/atproto/group-host/tab-store.ts";
import { createCommunityTabs } from "../libs/atproto/group-host/tabs.ts";
import { serviceDid } from "../libs/atproto/service-identity.ts";
import { atproto, guardedFetch, libraryFetch } from "../libs/egress/index.ts";
import { type CommunityNotices, createCommunityNotices } from "../domains/communities/notices.ts";
import { parseDid } from "../domains/identity/index.ts";
import { MAX_FILE_BYTES } from "../domains/image/image.ts";
import { checkedRead } from "../domains/image/served.ts";
import { notify } from "../domains/notifications/notifications.ts";
import { communitySource } from "../domains/notifications/settings.ts";
import { IMAGE_COLLECTION } from "../domains/page/page-commit.ts";
import { warnOnFailure } from "../shared/log/index.ts";
import type { GraphWiring } from "./graph.ts";
import type { Images } from "./images.ts";
import { wirePageLease } from "./page-cards.ts";
import type { Stores } from "./stores.ts";

export function wireCommunities(
  stores: Stores,
  { pictureCheck, verdicts, avatarConverter }: Images,
  { notificationSettings }: GraphWiring,
) {
  const { config, log, client, pdsCall, guard, serviceIdentity, groupGrants, memberUser, notificationStore, identity } =
    stores;
  const groupHostDid = config.GROUP_HOST_URL === undefined ? undefined : serviceDid(config.GROUP_HOST_URL);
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
          fetch: libraryFetch(guard),
          log,
        });
  const communityDirectory =
    config.GROUP_HOST_URL === undefined || groupHostDid === undefined || serviceIdentity === undefined
      ? undefined
      : createGroupDirectory({
          url: new URL(config.GROUP_HOST_URL),
          did: groupHostDid,
          identity: serviceIdentity,
          fetch: libraryFetch(guard),
        });
  const actAsGroup =
    config.GROUP_HOST_URL === undefined || groupHostDid === undefined
      ? undefined
      : createActAsGroup({
          url: new URL(config.GROUP_HOST_URL),
          did: groupHostDid,
          client,
          pdsCall,
          fetch: libraryFetch(guard),
        });
  const tabLease = wirePageLease(stores);
  const communityMembership =
    config.GROUP_HOST_URL === undefined || groupHostDid === undefined || actAsGroup === undefined
      ? undefined
      : createGroupMembership({
          url: new URL(config.GROUP_HOST_URL),
          did: groupHostDid,
          pdsCall,
          asGroup: actAsGroup,
          fetch: libraryFetch(guard),
          stillHeld: tabLease.stillHeld,
        });
  const communityTabs =
    config.GROUP_HOST_URL === undefined || groupHostDid === undefined || serviceIdentity === undefined
      ? undefined
      : createCommunityTabs({
          url: new URL(config.GROUP_HOST_URL),
          did: groupHostDid,
          identity: serviceIdentity,
          pdsCall,
          fetch: libraryFetch(guard),
        });
  const communityTabStore =
    config.GROUP_HOST_URL === undefined || groupHostDid === undefined || actAsGroup === undefined
      ? undefined
      : createTabStore({
          url: new URL(config.GROUP_HOST_URL),
          did: groupHostDid,
          pdsCall,
          fetch: libraryFetch(guard),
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
          fetch: libraryFetch(guard),
          asGroup: actAsGroup,
        });
  const communityImages =
    config.GROUP_HOST_URL === undefined || groupHostDid === undefined || serviceIdentity === undefined
      ? undefined
      : createTabImages({
          url: new URL(config.GROUP_HOST_URL),
          did: groupHostDid,
          identity: serviceIdentity,
          pdsCall,
          fetch: libraryFetch(guard),
          fileFetch: guardedFetch(guard, atproto, { timeoutMs: 10_000, maxBytes: MAX_FILE_BYTES }),
        });
  const communityAvatars =
    config.GROUP_HOST_URL === undefined || groupHostDid === undefined || serviceIdentity === undefined
      ? undefined
      : createGroupAvatars({
          url: new URL(config.GROUP_HOST_URL),
          did: groupHostDid,
          identity: serviceIdentity,
          fetch: libraryFetch(guard),
          fileFetch: guardedFetch(guard, atproto, { timeoutMs: 10_000, maxBytes: MAX_GROUP_AVATAR_BYTES }),
          convert: avatarConverter,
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
          tell: async (to, reason, group, topic) => {
            try {
              const userId = await memberUser(to);
              if (userId === null) return;
              await notify(
                {
                  insert: async (notification) => {
                    const choice = await notificationSettings.choose(to, notification);
                    if (!choice.show) return;
                    await notificationStore.insertUnder(userId, { ...notification, counted: choice.badge }, 1, 24);
                  },
                },
                { reason, community: group, ...(topic === undefined ? {} : { topic }) },
              );
            } catch {
              log.warn("communities.tell_failed", { reason });
            }
          },
          forget: async (member, group) => {
            await notificationSettings.forget(member, communitySource(group));
          },
        });
  return {
    communityMembership,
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
            communityImages: checkedRead(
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
      tabs: communityTabs,
      tabStore: communityTabStore,
      tabLease,
      joinForms: communityJoinForms,
      ...(communityNotices === undefined ? {} : { notices: communityNotices }),
    },
  };
}

export type Communities = ReturnType<typeof wireCommunities>;
