// Taking a card off a community page only edits that page: the card is the community's, and other pages may name it.
// Deleting it is a separate act, offered only for a card no page in the same store names any more.
import { cardRefs, parsedPage } from "../profile/public-page.ts";

/**
 * Of `rkeys`, the cards none of `pages` names: those, and only those, may be deleted with the edit. `pages` are every
 * page record in the store the cards are in (the community's repo, or its member space) as they will be after the
 * edit. A page that cannot be read could name any card, so then nothing may be deleted.
 */
export function unnamedCards(community: string, pages: readonly unknown[], rkeys: readonly string[]): string[] {
  if (pages.some((page) => parsedPage(page) === undefined)) return [];
  const named = new Set(pages.flatMap((page) => cardRefs(community, page).map((ref) => ref.rkey)));
  return rkeys.filter((rkey) => !named.has(rkey));
}
