// The scope the OAuth client asks for: `atproto` plus each record it writes (`repo:sh.unset.actor.profile` and the
// rest), written out, since a permission set must resolve on the network and our lexicons are not published yet. Only
// collections the code writes today are asked for, and those in COMING_SPACE_SCOPES.
// UNDECIDED_SCOPES are not asked for.
//
// A sign-in needs `atproto` (the library's check) and private spaces (pds/private-space-check.ts). Any other scope a
// member leaves out, or signed in before, stops only what needs it, with `scope_missing` until they sign in again.
import { IncludeScope, ScopePermissions, SpacePermission } from "@atproto/oauth-scopes";
import { sh } from "@unset-sh/lexicons";

/** Our profile record's collection. */
export const PROFILE_NSID = "sh.unset.actor.profile";
/** The collections the API writes for a member: the profile, the main page, and the cards the page lists. */
export const PAGE_NSIDS = [PROFILE_NSID, "sh.unset.actor.page", "sh.unset.card"] as const;

/**
 * Card pictures (shared/documents/own-documents.ts): a draft's WebP file, which a chosen avatar is too, and the library
 * image record that holds it. A blob scope names MIME types only.
 */
export const PICTURE_SCOPES = ["blob:image/webp", "repo:sh.unset.embed.image"] as const;

/** The member's encrypted chat key copy (pds/space-repo.ts createChatKeyCopies): a JSON ciphertext blob named by a record in their private space. */
export const KEY_COPY_BLOB_SCOPE = "blob:application/json";

/** Whether `granted` (a token's scope) lets the key copy's file be uploaded, so a grant without it uploads nothing. */
export const allowsKeyCopy = (granted: string): boolean =>
  new ScopePermissions(granted.split(" ").filter((token) => token !== "")).allowsBlob({ mime: "application/json" });

const PAGE_SPACES = [
  sh.unset.space.private,
  sh.unset.space.followers,
  sh.unset.space.friends,
  sh.unset.space.chosen,
].map((space) => space.main.spaceType);

/**
 * Whether `granted` lets `did`'s saves carry the fence (pds/space-fence.ts) in each space a page is kept in, so that one
 * which comes late is refused. A PDS writes the member's DID where the scope left the authority out.
 */
export function allowsFence(granted: string, did: string): boolean {
  const permissions = new ScopePermissions(granted.split(" ").filter((token) => token !== ""));
  return PAGE_SPACES.every((spaceType) =>
    (["create", "delete"] as const).every((action) =>
      [did, "self"].some((authority) =>
        permissions.allowsSpace(
          { spaceType, authority, skey: "self" } as Parameters<ScopePermissions["allowsSpace"]>[0],
          { collection: sh.unset.fence.$type, action },
        ),
      ),
    ),
  );
}

/** The space type that holds a member's private cards and their private page (libs/atproto/pds/space-repo.ts). */
export const PRIVATE_SPACE = "sh.unset.space.private";

/** The space type that holds what one plugin stored for a member, one space for each plugin (pds/plugin-spaces.ts). */
export const PLUGIN_SPACE = "sh.unset.space.plugin";

/**
 * In the order the PDS writes it back. Lets the API make plugin spaces and read and write values in them, and nothing else. For a member who
 * did not grant it plugins store nothing until they sign in again.
 */
export const PLUGIN_SPACES_SCOPE = `space:${PLUGIN_SPACE}?collection=${sh.unset.fence.$type}&collection=${sh.unset.plugin.value.$type}&manage=create`;

/**
 * The earlier record of a member's look (shared/documents/style.ts): deleted when the look moves into their page, and
 * with the account. Nothing writes one any more.
 */
export const EARLIER_LOOK_SCOPE = `repo:${sh.unset.actor.style.$type}?action=delete`;

/** Public protocol discovery declaration. Existing grants need renewed consent before publishing it. */
export const GRAPH_DECLARATION_SCOPE = `repo:${sh.unset.graph.declaration.$type}`;

/** Public copies of accepted follows and friendships, published when the member's preferences ask (modules/graph `publish`). */
export const GRAPH_PUBLIC_SCOPES = [
  `repo:${sh.unset.graph.follow.$type}`,
  `repo:${sh.unset.graph.friend.$type}`,
] as const;

/**
 * The checked-in permission set and space collections, written out so the PDS can grant them without fetching
 * unpublished draft lexicons. Keeps the set's exact actions, management permissions and authority restrictions, and
 * never widens a missing declaration to wildcard collections. Changing them needs renewed consent.
 */
const spaceDeclarations = Object.values(sh.unset.space).map((declaration) => declaration.main);
export const SPACES_SCOPE = new IncludeScope(sh.unset.authSpaces.main.nsid)
  .toPermissions({
    type: "permission-set",
    permissions: sh.unset.authSpaces.main.permissions.map((permission) => ({
      type: "permission",
      resource: permission.resource,
      ...permission.options,
    })),
  })
  .map((permission) => {
    if (!(permission instanceof SpacePermission)) throw new Error("Expected a space permission");
    const declaration = spaceDeclarations.find((space) => space.spaceType === permission.spaceType);
    if (!declaration) throw new Error("Missing space declaration");
    const declared = declaration.collections.map((collection) => collection.$type);
    return permission.withDefaultCollections(declared).toString();
  })
  .join(" ");

/**
 * Spaces nothing uses yet, asked for early so that a member agrees once. A grant leaves this list when the permission set
 * (packages/lexicons, sh.unset.authSpaces) names it. The PDS grants only what is written here, so each names its
 * collections and the fewest actions that do, in the order the PDS writes them back.
 */
export const COMING_SPACE_SCOPES = [
  // Friend requests and answers other apps can read too: read where they reach the member, left in others' inboxes, and
  // taken back there. A request never changes; an answer can.
  "space:sh.unset.space.inbox?collection=sh.unset.friendship.request&collection=sh.unset.friendship.response&action=read",
  "space:sh.unset.space.inbox?authority=*&collection=sh.unset.friendship.request&action=create&action=delete",
  "space:sh.unset.space.inbox?authority=*&collection=sh.unset.friendship.response&action=create&action=update&action=delete",
] as const;

/**
 * Waiting for a decision, and not asked for: to switch one on, move it to the list it belongs to. Doing that after
 * members signed in means each has to agree once more.
 */
export const UNDECIDED_SCOPES = [
  // Every waiting request to join a community; the call used today gives the first hundred.
  "rpc:org.atgrp.listJoinRequests?aud=*",
  // The member's own word, in a community's member list, that they are in it: other apps look for it.
  "space:org.atgrp.members?authority=*&collection=org.atgrp.confirmation&action=create&action=delete",
  // Lists the inboxes the member left something in, so that deleting the account finds every notice, also for someone our
  // lists no longer name.
  "space:sh.unset.space.inbox?authority=*&collection=sh.unset.graph.notice&action=read_self",
] as const;

/**
 * Whether the member's email is confirmed (shared/identity/email.ts, pds/email-check.ts). The PDS leaves `email` and
 * `emailConfirmed` out of com.atproto.server.getSession unless the grant allows `account:email` read. The
 * address itself is never kept or logged.
 */
export const ACCOUNT_EMAIL_SCOPE = "account:email";

/** Reporting an account (pds/report.ts): the PDS forwards createReport to the moderation service the call names. */
export const REPORT_SCOPE = "rpc:com.atproto.moderation.createReport?aud=*";

/** Founding a community (group-host/provision.ts): service auth from the member's PDS to the group host, for redeeming unset's admission and for provisionGroup. */
export const GROUP_FOUNDING_SCOPES = [
  "rpc:org.atgrp.internal.redeemAdmission?aud=*",
  "rpc:org.atgrp.internal.provisionGroup?aud=*",
] as const;

/**
 * A member's dealings with communities (group-host/membership.ts, tabs.ts, tab-images.ts, as-group.ts): service auth from their PDS
 * to the group host for listing, joining, leaving, member lists, reading tabs and their pictures, and editing them as the group.
 */
export const GROUP_MEMBER_SCOPES = [
  "rpc:org.atgrp.internal.getActorGroups?aud=*",
  "rpc:org.atgrp.internal.getGroup?aud=*",
  "rpc:org.atgrp.internal.listMembers?aud=*",
  "rpc:org.atgrp.internal.listSpaceRecords?aud=*",
  "rpc:org.atgrp.internal.getSpaceBlob?aud=*",
  "rpc:org.atgrp.internal.getGroupAuth?aud=*",
  "rpc:org.atgrp.requestJoin?aud=*",
  "rpc:org.atgrp.leaveGroup?aud=*",
  "rpc:org.atgrp.cancelJoinRequest?aud=*",
  "rpc:org.atgrp.denyJoinRequest?aud=*",
] as const;

/** What unset asks for on a community it founds. The host takes only scopes this client's metadata declares. */
export const GROUP_SCOPE = "atproto";

/** What the client requests and declares in its metadata. */
export const SCOPE = [
  "atproto",
  ...PAGE_NSIDS.map((nsid) => `repo:${nsid}`),
  ...PICTURE_SCOPES,
  EARLIER_LOOK_SCOPE,
  KEY_COPY_BLOB_SCOPE,
  GRAPH_DECLARATION_SCOPE,
  ...GRAPH_PUBLIC_SCOPES,
  SPACES_SCOPE,
  ...COMING_SPACE_SCOPES,
  PLUGIN_SPACES_SCOPE,
  ACCOUNT_EMAIL_SCOPE,
  REPORT_SCOPE,
  ...GROUP_FOUNDING_SCOPES,
  ...GROUP_MEMBER_SCOPES,
].join(" ");

/** Whether sign-in asks for the plugin spaces. */
export const ASKS_FOR_PLUGIN_SPACES = SCOPE.split(" ").includes(PLUGIN_SPACES_SCOPE);

/**
 * Whether a sign-in with `scope` may delete what the member wrote as `collection`: in a space of `space.type` that is
 * `space.authority`'s (`self` for the member's own, as `SCOPE` has it), or in their public repo. What today's `SCOPE` may not, no new sign-in changes.
 */
export function maySignInDelete(
  collection: string,
  space: { readonly type: string; readonly authority: string } | undefined,
  scope: string,
): boolean {
  const permissions = new ScopePermissions(scope.split(" "));
  if (space === undefined) return permissions.allowsRepo({ collection, action: "delete" });
  type Asked = Parameters<ScopePermissions["allowsSpace"]>;
  return permissions.allowsSpace(
    { spaceType: space.type, authority: space.authority, skey: "self" } as Asked[0],
    { collection, action: "delete" } as Asked[1],
  );
}
