// The scope the OAuth client asks for and the grant a sign-in needs (P2.04; plan §3): `atproto`, and write access to
// the records a member's page is made of, each written out (`repo:sh.unset.actor.profile` and the rest): a permission
// set (`include:` sh.unset.actor.authProfile) must resolve on the network, and our lexicons are not published yet.
// Only collections the code writes today are asked for (least privilege): the profile, the page and the cards
// (adapters/atproto/pds: profile-store, page-store, card-repo). A feature adds its collection's scope in the same pull
// request as its first write; a member signed in earlier then consents once more, which `grantCovers` reports as
// missing. A grant wider than this one still covers it. Coverage is decided by the pinned
// @atproto/oauth-scopes 0.5.14 matcher (`ScopePermissions`), never by comparing strings.
import { ScopePermissions } from "@atproto/oauth-scopes";

/** Our profile record's collection. */
export const PROFILE_NSID = "sh.unset.actor.profile";
/** The collections the API writes for a member: the profile, the main page, and the cards the page lists. */
export const PAGE_NSIDS = [PROFILE_NSID, "sh.unset.actor.page", "sh.unset.card"] as const;

/** What the client requests and declares in its metadata. */
export const SCOPE = ["atproto", ...PAGE_NSIDS.map((nsid) => `repo:${nsid}`)].join(" ");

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
