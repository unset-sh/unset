// A community's roles and the card tabs they read. Each tab is read by one role and every role above it, so adding a
// role (a moderator between member and admin) is one entry in COMMUNITY_ROLES, and every tab's grants follow.

/** A community's roles, lowest first: a role reads every tab the roles below it read. */
export const COMMUNITY_ROLES = ["member", "admin"] as const;
export type CommunityRole = (typeof COMMUNITY_ROLES)[number];

/** The role that edits every tab as the group. */
export const EDITOR_ROLE: CommunityRole = "admin";

/** The tabs only some roles read, widest first. */
export const ROLE_TABS = ["members", "admins"] as const;
export type RoleTab = (typeof ROLE_TABS)[number];

/** Every card tab, widest first: Public, which anyone reads, then the role tabs. */
export const TAB_NAMES = ["public", ...ROLE_TABS] as const;
export type TabName = (typeof TAB_NAMES)[number];

/** The lowest role that reads each role tab. */
const LOWEST_READER: Record<RoleTab, CommunityRole> = { members: "member", admins: "admin" };

/** The roles that read `tab`, lowest first; every role for Public. */
export function readersOf(tab: TabName): readonly CommunityRole[] {
  return tab === "public" ? COMMUNITY_ROLES : COMMUNITY_ROLES.slice(COMMUNITY_ROLES.indexOf(LOWEST_READER[tab]));
}

/** The tabs a holder of `roles` reads, widest first. */
export function tabsReadBy(roles: readonly string[]): readonly TabName[] {
  return TAB_NAMES.filter((tab) => readersOf(tab).some((role) => tab === "public" || roles.includes(role)));
}
