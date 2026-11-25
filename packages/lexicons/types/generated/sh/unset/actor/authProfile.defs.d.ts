import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.actor.authProfile";
type $nsid = typeof $nsid;
export { $nsid };
/** What an app needs to write an account's unset.sh profile, pages and cards (sh.unset.actor). Other features get their own permission set in their own group, so this set never grows beyond sh.unset.actor. */
declare const main: l.PermissionSet<"sh.unset.actor.authProfile", readonly [l.Permission<"repo", l.Params>]>;
export { main };
