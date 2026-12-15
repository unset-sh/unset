import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.authSpaces";
type $nsid = typeof $nsid;
export { $nsid };
/** What an app needs for an account's unset.sh spaces (atproto permissioned spaces, @atproto/oauth-scopes 0.6.0 space permissions). The PDS resolves this set when it issues each token, so a space type added here later is covered at the member's next token refresh with no new consent. Sits at sh.unset so it may name every sh.unset.space.* type (a set only covers NSIDs under its own group). */
declare const main: l.PermissionSet<"sh.unset.authSpaces", readonly [l.Permission<"space", l.Params>, l.Permission<"space", l.Params>, l.Permission<"space", l.Params>, l.Permission<"space", l.Params>, l.Permission<"space", l.Params>, l.Permission<"space", l.Params>, l.Permission<"space", l.Params>, l.Permission<"space", l.Params>, l.Permission<"space", l.Params>]>;
export { main };
