// The scope the OAuth client asks for and the grant a sign-in needs: `atproto`, and write access to
// the records a member's page is made of, each written out (`repo:sh.unset.actor.profile` and the rest): a permission
// set (`include:` sh.unset.authProfile) must resolve on the network, and our lexicons are not published yet.
// Only collections the code writes today are asked for (least privilege): the profile, the page and the cards
// (adapters/atproto/pds: profile-store, page-store, card-repo). A feature adds its collection's scope in the same pull
// request as its first write; a member signed in earlier then consents once more, which `grantCovers` reports as
// missing. A grant wider than this one still covers it. Coverage is decided by the pinned
// @atproto/oauth-scopes 0.6.0 matcher (`ScopePermissions`), never by comparing strings.
//
// `blob:image/png` lets the API upload the member's generated avatar pictures (adapters/atproto/pds/blob-upload.ts).
// A blob scope names MIME types only (@atproto/oauth-scopes 0.6.0 BlobPermission: `blob:<accept>`, matched by
// `allowsBlob({ mime })`). It is asked for but not required: a member signed in before it was asked for keeps their
// session, and the profile is saved without the avatar when the PDS refuses the upload as scope_missing.
import { IncludeScope, ScopePermissions, SpacePermission } from "@atproto/oauth-scopes";
import { sh } from "@unset-sh/lexicons";

/** Our profile record's collection. */
export const PROFILE_NSID = "sh.unset.actor.profile";
/** The collections the API writes for a member: the profile, the main page, and the cards the page lists. */
export const PAGE_NSIDS = [PROFILE_NSID, "sh.unset.actor.page", "sh.unset.card"] as const;

/** The generated avatar's pictures, uploaded as PNG blobs. Asked for, not part of REQUIRED_GRANT. */
export const AVATAR_BLOB_SCOPE = "blob:image/png";

/**
 * Card pictures (domains/profile/own-documents.ts): a draft's WebP file and the library image record that holds it.
 * Asked for, not part of REQUIRED_GRANT: a member signed in before they were asked for keeps their session, and a save
 * that adds a picture stops with `scope_missing` until they sign in again.
 */
export const PICTURE_SCOPES = ["blob:image/webp", "repo:sh.unset.embed.image"] as const;

/**
 * The member's encrypted chat key copy (adapters/atproto/pds/space-repo.ts createChatKeyCopies): a JSON file of
 * ciphertext, uploaded as a blob and named by a record in their private space. Asked for, not part of REQUIRED_GRANT: a
 * member signed in before it was asked for keeps their session, and no copy is written until they sign in again.
 */
export const KEY_COPY_BLOB_SCOPE = "blob:application/json";

/** Whether `granted` (a token's scope) lets the key copy's file be uploaded, so a grant without it uploads nothing. */
export const allowsKeyCopy = (granted: string): boolean =>
  new ScopePermissions(granted.split(" ").filter((token) => token !== "")).allowsBlob({ mime: "application/json" });

/** The space type that holds a member's private cards and their private page (adapters/atproto/pds/space-repo.ts). */
export const PRIVATE_SPACE = "sh.unset.space.private";

/**
 * The member's chosen look (domains/profile/style.ts): an accent and a typeface pairing, public in their repo. Asked
 * for, not part of REQUIRED_GRANT: a member signed in before it was asked for keeps their session, and a style save
 * stops with `scope_missing` until they sign in again.
 */
export const STYLE_SCOPE = `repo:${sh.unset.actor.style.$type}`;

/** Public protocol discovery declaration. Existing grants need renewed consent before publishing it. */
export const GRAPH_DECLARATION_SCOPE = `repo:${sh.unset.graph.declaration.$type}`;

/**
 * Public copies of accepted follows and friendships, published only when the member's preferences ask (domains/graph
 * `publish`). Asked for, not part of REQUIRED_GRANT: an earlier grant publishes nothing until the member signs in again.
 */
export const GRAPH_PUBLIC_SCOPES = [
  `repo:${sh.unset.graph.follow.$type}`,
  `repo:${sh.unset.graph.friend.$type}`,
] as const;

/**
 * Materialize the checked-in permission set and space collections through the SDK. Explicit collections let the
 * PDS grant these scopes without fetching unpublished draft lexicons. No include scope leaves this client.
 * ASVS 10.2.3: preserve the set's exact actions, management permissions and authority restrictions; never widen
 * a missing declaration to wildcard collections. The existing authority "*" grants still require space membership.
 * Asked for, not part of REQUIRED_GRANT. Changes to these declarations require renewed consent, not just refresh.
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
 * Whether the member's email is confirmed (domains/identity/email.ts, adapters/atproto/pds/email-check.ts): reading it
 * from the PDS's com.atproto.server.getSession, which leaves `email` and `emailConfirmed` out of its answer unless the
 * grant allows `account:email` read (bluesky-social/atproto packages/pds/src/api/com/atproto/server/getSession.ts
 * `output()`, `allowsAccount({ attr: 'email', action: 'read' })`). @atproto/oauth-scopes 0.6.0 AccountPermission
 * parses it, with `action` read by default. Asked for, not part of REQUIRED_GRANT: a member signed in before it was asked
 * for keeps their session, and their email reads as unknown until they sign in again. The address itself is never
 * kept or logged; only the confirmation is.
 */
export const ACCOUNT_EMAIL_SCOPE = "account:email";

/**
 * Reporting an account (adapters/atproto/pds/report.ts): the PDS forwards createReport to any moderation service the
 * call names. Asked for, not part of REQUIRED_GRANT: a member signed in before it was asked for gets `scope_missing`
 * when they report, until they sign in again.
 */
export const REPORT_SCOPE = "rpc:com.atproto.moderation.createReport?aud=*";

/**
 * Founding a community (adapters/atproto/group-host/provision.ts): service auth from the member's PDS to the group host,
 * for redeeming unset's admission and for provisionGroup. Asked for, not part of REQUIRED_GRANT: a member signed in
 * before they were asked for gets `scope_missing` when they found one, until they sign in again.
 */
export const GROUP_FOUNDING_SCOPES = [
  "rpc:org.atgrp.internal.redeemAdmission?aud=*",
  "rpc:org.atgrp.internal.provisionGroup?aud=*",
] as const;

/**
 * A member's own dealings with communities (adapters/atproto/group-host/membership.ts): service auth from their PDS to
 * the group host for listing their groups, their standing in one, joining, leaving, the member list, reading a
 * community's tabs (group-host/tabs.ts) and editing them as the group (group-host/as-group.ts). Asked for, not part of
 * REQUIRED_GRANT: a member signed in before they were asked for gets `scope_missing` until they sign in again.
 */
export const GROUP_MEMBER_SCOPES = [
  "rpc:org.atgrp.internal.getActorGroups?aud=*",
  "rpc:org.atgrp.internal.getGroup?aud=*",
  "rpc:org.atgrp.internal.listMembers?aud=*",
  "rpc:org.atgrp.internal.listSpaceRecords?aud=*",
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
  AVATAR_BLOB_SCOPE,
  ...PICTURE_SCOPES,
  STYLE_SCOPE,
  KEY_COPY_BLOB_SCOPE,
  GRAPH_DECLARATION_SCOPE,
  ...GRAPH_PUBLIC_SCOPES,
  SPACES_SCOPE,
  ACCOUNT_EMAIL_SCOPE,
  REPORT_SCOPE,
  ...GROUP_FOUNDING_SCOPES,
  ...GROUP_MEMBER_SCOPES,
].join(" ");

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
