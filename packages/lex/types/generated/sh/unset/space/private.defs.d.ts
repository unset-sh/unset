import { l } from '@atproto/lex-schema';
import * as UnsetCard from '../card.defs.ts';
import * as ActorPage from '../actor/page.defs.ts';
import * as EmbedImage from '../embed/image.defs.ts';
import * as ActorPreferences from '../actor/preferences.defs.ts';
import * as GraphFollow from '../graph/follow.defs.ts';
import * as GraphFriend from '../graph/friend.defs.ts';
import * as GraphBlock from '../graph/block.defs.ts';
import * as GraphAnswer from '../graph/answer.defs.ts';
import * as GraphMute from '../graph/mute.defs.ts';
declare const $nsid = "sh.unset.space.private";
type $nsid = typeof $nsid;
export { $nsid };
/** The account's private space, under the personal policy: only the account and the apps it allows read or write it. Drafts and "Only me" pages, preferences, and the account's own side of its relationships. */
declare const main: l.Space<"literal:self", "sh.unset.space.private", l.RecordSchema<"any", "sh.unset.actor.page", l.Validator<Omit<ActorPage.Main, "$type">, Omit<ActorPage.Main, "$type">>> | l.RecordSchema<"literal:self", "sh.unset.actor.preferences", l.Validator<Omit<ActorPreferences.Main, "$type">, Omit<ActorPreferences.Main, "$type">>> | l.RecordSchema<"tid", "sh.unset.card", l.Validator<Omit<UnsetCard.Main, "$type">, Omit<UnsetCard.Main, "$type">>> | l.RecordSchema<"tid", "sh.unset.embed.image", l.Validator<Omit<EmbedImage.Main, "$type">, Omit<EmbedImage.Main, "$type">>> | l.RecordSchema<"any", "sh.unset.graph.answer", l.Validator<Omit<GraphAnswer.Main, "$type">, Omit<GraphAnswer.Main, "$type">>> | l.RecordSchema<"any", "sh.unset.graph.block", l.Validator<Omit<GraphBlock.Main, "$type">, Omit<GraphBlock.Main, "$type">>> | l.RecordSchema<"any", "sh.unset.graph.follow", l.Validator<Omit<GraphFollow.Main, "$type">, Omit<GraphFollow.Main, "$type">>> | l.RecordSchema<"any", "sh.unset.graph.friend", l.Validator<Omit<GraphFriend.Main, "$type">, Omit<GraphFriend.Main, "$type">>> | l.RecordSchema<"any", "sh.unset.graph.mute", l.Validator<Omit<GraphMute.Main, "$type">, Omit<GraphMute.Main, "$type">>>>;
export { main };
declare const $spaceType = "sh.unset.space.private";
type $spaceType = typeof $spaceType;
export { $spaceType };
