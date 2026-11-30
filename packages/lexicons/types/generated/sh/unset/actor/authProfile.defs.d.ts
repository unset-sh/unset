import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.actor.authProfile";
type $nsid = typeof $nsid;
export { $nsid };
/** What an app needs to write an account's unset.sh profile and pages, and the records a page writes: its cards (sh.unset.card) and the library images and galleries they show (sh.unset.embed.image, sh.unset.gallery). Other features get their own permission set. */
declare const main: l.PermissionSet<"sh.unset.actor.authProfile", readonly [l.Permission<"repo", l.Params>]>;
export { main };
