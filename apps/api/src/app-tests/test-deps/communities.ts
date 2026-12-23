// Fakes for communities, membership and their join forms.
import type { InternalApiDeps } from "../../app.ts";
import { unused } from "./unused.ts";

export const communityDefaults = {
  communities: unused("communities"),
  listedCommunities: unused("listedCommunities"),
  membership: {
    communitiesOf: unused("membership.communitiesOf"),
    standing: unused("membership.standing"),
    join: unused("membership.join"),
    leave: unused("membership.leave"),
    members: unused("membership.members"),
    joined: unused("membership.joined"),
    answer: unused("membership.answer"),
    setJoinPolicy: unused("membership.setJoinPolicy"),
    avatar: unused("membership.avatar"),
    setAvatar: unused("membership.setAvatar"),
  },
  memberHandle: () => Promise.resolve({ status: "unavailable" as const }),
  inactiveAmong: () => Promise.resolve(new Set<never>()),
  tabs: unused("tabs"),
  tabStore: unused("tabStore"),
  tabLease: { run: (_tab, save) => save(), guard: (repo) => repo },
  joinForms: {
    read: unused("joinForms.read"),
    write: unused("joinForms.write"),
  },
  members: { has: unused("members.has"), standing: () => Promise.resolve("known" as const) },
} satisfies Partial<InternalApiDeps>;
