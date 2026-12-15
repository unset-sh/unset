export const ROLE_TABS = ["members", "admins"] as const;
export type RoleTab = (typeof ROLE_TABS)[number];

export const COMMUNITY_TABS = ["public", ...ROLE_TABS] as const;
/** A community's card tabs; each role tab is read only by the roles the group host gives it. */
export type CommunityTab = (typeof COMMUNITY_TABS)[number];

export const tabOf = (asked: string | null, allowed: readonly CommunityTab[] = COMMUNITY_TABS): CommunityTab =>
  allowed.find((each) => each === asked) ?? "public";
