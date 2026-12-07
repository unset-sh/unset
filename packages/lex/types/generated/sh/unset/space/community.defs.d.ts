import { l } from '@atproto/lex-schema';
import * as CommunityRole from '../community/role.defs.ts';
import * as ActorPage from '../actor/page.defs.ts';
import * as UnsetCard from '../card.defs.ts';
import * as EmbedImage from '../embed/image.defs.ts';
declare const $nsid = "sh.unset.space.community";
type $nsid = typeof $nsid;
export { $nsid };
/** A member space whose authority is the community's own account (sh.unset.community.declaration) and whose member list is the community's members. Members read; only the community's account writes, so its records are the community's: the roles, and the pages, cards and pictures for members only. */
declare const main: l.Space<"literal:main", "sh.unset.space.community", l.RecordSchema<"any", "sh.unset.actor.page", l.Validator<Omit<ActorPage.Main, "$type">, Omit<ActorPage.Main, "$type">>> | l.RecordSchema<"tid", "sh.unset.card", l.Validator<Omit<UnsetCard.Main, "$type">, Omit<UnsetCard.Main, "$type">>> | l.RecordSchema<"any", "sh.unset.community.role", l.Validator<Omit<CommunityRole.Main, "$type">, Omit<CommunityRole.Main, "$type">>> | l.RecordSchema<"tid", "sh.unset.embed.image", l.Validator<Omit<EmbedImage.Main, "$type">, Omit<EmbedImage.Main, "$type">>>>;
export { main };
declare const $spaceType = "sh.unset.space.community";
type $spaceType = typeof $spaceType;
export { $spaceType };
