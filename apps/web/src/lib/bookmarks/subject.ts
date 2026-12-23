// What a bookmark of something here names (packages/lexicons/lexicons/community/lexicon/bookmarks/bookmark.json).
import type { PublicCard } from "../card-board/cards.ts";

/** An account's main page, or a community's Overview, whoever may see it: the at:// address, with the DID. */
export const pageSubject = (did: string) => `at://${did}/sh.unset.actor.page/self`;

/** A card on `did`'s page: its address in the space it is shared in, or in the repository when public; else none. */
export const cardSubject = (did: string, card: PublicCard): string | undefined =>
  card.address ?? (card.rkey === undefined ? undefined : `at://${did}/sh.unset.card/${card.rkey}`);

/** The anchor of the card `subject` names on its owner's page. */
export const cardAnchor = (subject: string) => `card-${subject.slice(subject.lastIndexOf("/") + 1)}`;

/** One of the member's bookmark records, as the version they were shown. */
export type SeenRecord = { readonly key: string; readonly version: string };

/**
 * Whether something is saved, the record key a save of it is made with, also when it is sent again, and the records a
 * removal takes: those the member was shown, so one sent again never takes a bookmark made since.
 */
export type BookmarkState = {
  readonly saved: boolean;
  readonly key: string;
  readonly records: readonly SeenRecord[];
};

/** A record as a removal's form names it, in a field `record` for each. */
export const recordField = ({ key, version }: SeenRecord) => `${key} ${version}`;
