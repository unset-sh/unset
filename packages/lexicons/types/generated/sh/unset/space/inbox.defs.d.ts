import { l } from '@atproto/lex-schema';
import * as GraphFollowRequest from '../graph/followRequest.defs.ts';
import * as GraphFriendRequest from '../graph/friendRequest.defs.ts';
import * as GraphNotice from '../graph/notice.defs.ts';
declare const $nsid = "sh.unset.space.inbox";
type $nsid = typeof $nsid;
export { $nsid };
/** A member space where anyone signed in may write (publicWrite) and only the owner reads (publicRead off). Each writer's records stay in their own repo in the space. Blocked accounts are listed as members with neither read nor write, which shuts them out. */
declare const main: l.Space<"literal:self", "sh.unset.space.inbox", l.RecordSchema<"literal:self", "sh.unset.graph.followRequest", l.Validator<Omit<GraphFollowRequest.Main, "$type">, Omit<GraphFollowRequest.Main, "$type">>> | l.RecordSchema<"literal:self", "sh.unset.graph.friendRequest", l.Validator<Omit<GraphFriendRequest.Main, "$type">, Omit<GraphFriendRequest.Main, "$type">>> | l.RecordSchema<"tid", "sh.unset.graph.notice", l.Validator<Omit<GraphNotice.Main, "$type">, Omit<GraphNotice.Main, "$type">>>>;
export { main };
declare const $spaceType = "sh.unset.space.inbox";
type $spaceType = typeof $spaceType;
export { $spaceType };
