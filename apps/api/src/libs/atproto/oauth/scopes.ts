// The scope the OAuth client asks for and the grant a sign-in needs: `atproto` plus write access to the records a
// member's page is made of, each written out (`repo:sh.unset.actor.profile` and the rest), since a permission set
// must resolve on the network and our lexicons are not published yet. Only collections the code writes today are
// asked for. A grant wider than this one still covers it; coverage is decided by the @atproto/oauth-scopes matcher
// (`ScopePermissions`), not by comparing strings.
//
// Scopes described as optional are asked for but not part of REQUIRED_GRANT: a member signed in before one was asked
// for keeps their session, and the feature reports `scope_missing` until they sign in again.
import { IncludeScope, ScopePermissions, SpacePermission } from "@atproto/oauth-scopes";
import { sh } from "@unset-sh/lexicons";

/** Our profile record's collection. */
export const PROFILE_NSID = "sh.unset.actor.profile";
/** The collections the API writes for a member: the profile, the main page, and the cards the page lists. */
export const PAGE_NSIDS = [PROFILE_NSID, "sh.unset.actor.page", "sh.unset.card"] as const;

/** Card pictures (shared/documents/own-documents.ts): a draft's WebP file, which a chosen avatar is too, and the library image record that holds it. A blob scope names MIME types only. Optional. */
export const PICTURE_SCOPES = ["blob:image/webp", "repo:sh.unset.embed.image"] as const;

/** The member's encrypted chat key copy (pds/space-repo.ts createChatKeyCopies): a JSON ciphertext blob named by a record in their private space. Optional. */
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
 * Lets the API make plugin spaces and read and write values in them, and nothing else. Optional: a member signed in
 * before it was asked for keeps their session, and plugins store nothing for them until they sign in again.
 */
export const PLUGIN_SPACES_SCOPE = `space:${PLUGIN_SPACE}?manage=create&collection=${sh.unset.plugin.value.$type}&collection=${sh.unset.fence.$type}`;

/**
 * The member's chosen look (shared/documents/style.ts): an accent and a typeface pairing, public in their repo. Asked
 * for, not part of REQUIRED_GRANT: a member signed in before it was asked for keeps their session, and a style save
 * stops with `scope_missing` until they sign in again.
 */
export const STYLE_SCOPE = `repo:${sh.unset.actor.style.$type}`;

/** Public protocol discovery declaration. Existing grants need renewed consent before publishing it. */
export const GRAPH_DECLARATION_SCOPE = `repo:${sh.unset.graph.declaration.$type}`;

/** Public copies of accepted follows and friendships, published when the member's preferences ask (modules/graph `publish`). Optional. */
export const GRAPH_PUBLIC_SCOPES = [
  `repo:${sh.unset.graph.follow.$type}`,
  `repo:${sh.unset.graph.friend.$type}`,
] as const;

/**
 * The checked-in permission set and space collections, written out so the PDS can grant them without fetching
 * unpublished draft lexicons. Keeps the set's exact actions, management permissions and authority restrictions, and
 * never widens a missing declaration to wildcard collections. Changing them needs renewed consent. Optional.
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
    return permission.withDefaultCollections(declaration.collections.map((collection) => collection.$type)).toString();
  })
  .join(" ");

/**
 * Whether the member's email is confirmed (shared/identity/email.ts, pds/email-check.ts). The PDS leaves `email` and
 * `emailConfirmed` out of com.atproto.server.getSession unless the grant allows `account:email` read. Optional; the
 * address itself is never kept or logged.
 */
export const ACCOUNT_EMAIL_SCOPE = "account:email";

/** Reporting an account (pds/report.ts): the PDS forwards createReport to the moderation service the call names. Optional. */
export const REPORT_SCOPE = "rpc:com.atproto.moderation.createReport?aud=*";

/** Founding a community (group-host/provision.ts): service auth from the member's PDS to the group host, for redeeming unset's admission and for provisionGroup. Optional. */
export const GROUP_FOUNDING_SCOPES = [
  "rpc:org.atgrp.internal.redeemAdmission?aud=*",
  "rpc:org.atgrp.internal.provisionGroup?aud=*",
] as const;

/**
 * A member's dealings with communities (group-host/membership.ts, tabs.ts, tab-images.ts, as-group.ts): service auth from their PDS
 * to the group host for listing, joining, leaving, member lists, reading tabs and their pictures, and editing them as the group. Optional.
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
  STYLE_SCOPE,
  KEY_COPY_BLOB_SCOPE,
  GRAPH_DECLARATION_SCOPE,
  ...GRAPH_PUBLIC_SCOPES,
  SPACES_SCOPE,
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

type Requirement = { readonly scope: string; readonly granted: (permissions: ScopePermissions) => boolean };
const repoWrite = (collection: string): Requirement[] =>
  (["create", "update", "delete"] as const).map((action) => ({
    scope: `repo:${collection}?action=${action}`,
    granted: (permissions) => permissions.allowsRepo({ collection, action }),
  }));

/** The least a grant must hold to start a session: atproto, and writing every record a member's page is made of. */
const REQUIRED_GRANT: readonly Requirement[] = [
  { scope: "atproto", granted: (permissions) => permissions.scopes.has("atproto") },
  ...PAGE_NSIDS.flatMap(repoWrite),
];

/** Whether `granted` (the token response's scope) holds REQUIRED_GRANT. */
export function grantCovers(granted: string): { ok: true } | { ok: false; missing: string[] } {
  const permissions = new ScopePermissions(granted.split(" ").filter((token) => token !== ""));
  const missing = REQUIRED_GRANT.filter((requirement) => !requirement.granted(permissions)).map((r) => r.scope);
  return missing.length === 0 ? { ok: true } : { ok: false, missing };
}
