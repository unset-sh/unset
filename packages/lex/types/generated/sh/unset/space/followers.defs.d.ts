import { l } from '@atproto/lex-schema';
import * as UnsetCard from '../card.defs.ts';
import * as ActorPage from '../actor/page.defs.ts';
import * as EmbedImage from '../embed/image.defs.ts';
declare const $nsid = "sh.unset.space.followers";
type $nsid = typeof $nsid;
export { $nsid };
/** A member space whose member list is the owner's accepted followers, each with read only. Holds the owner's followers-only page. */
declare const main: l.Space<"literal:self", "sh.unset.space.followers", l.RecordSchema<"any", "sh.unset.actor.page", l.Validator<Omit<ActorPage.Main, "$type">, Omit<ActorPage.Main, "$type">>> | l.RecordSchema<"tid", "sh.unset.card", l.Validator<Omit<UnsetCard.Main, "$type">, Omit<UnsetCard.Main, "$type">>> | l.RecordSchema<"tid", "sh.unset.embed.image", l.Validator<Omit<EmbedImage.Main, "$type">, Omit<EmbedImage.Main, "$type">>>>;
export { main };
declare const $spaceType = "sh.unset.space.followers";
type $spaceType = typeof $spaceType;
export { $spaceType };
