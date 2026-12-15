// What a bookmark names (packages/lexicons/lexicons/sh/unset/bookmark.json): the at:// address of a page or a card, with the DID.

/** An account's main page, or a community's Overview. */
export const pageSubject = (did: string) => `at://${did}/sh.unset.actor.page/self`;

/** A card on someone's page, by its record key. */
export const cardSubject = (did: string, rkey: string) => `at://${did}/sh.unset.card/${rkey}`;
