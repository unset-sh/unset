// Cards for followers, friends or the people chosen, published where the protocol enforces who reads them: each
// audience's member space (sh.unset.space.followers, .friends, .chosen) holds a copy of the page listing the cards
// that audience sees, whether the whole page is for it or only some cards are, and the space host checks its member
// list on every read. The member edits in their private space as for any card that is not public; this copies the
// result. A card's pictures stay in the private space: unset shows them to whoever the audience space shows the card
// (GET /users/:actor/images). shortcut: another app reading the audience space gets the card without its pictures;
// copy the image records into the audience space when another app shows these pages.
import type { Did } from "../identity/index.ts";
import type { CardRepo } from "./card-repo.ts";
import type { DocumentWrite } from "./page-commit.ts";
import { CARD_COLLECTION, cardRef, parsedPage } from "./public-page.ts";
import { cardVisibility, MAIN_PAGE, PAGE_COLLECTION, type Visibility } from "./visibility.ts";

export const AUDIENCE_SPACES = {
  followers: "sh.unset.space.followers",
  friends: "sh.unset.space.friends",
  chosen: "sh.unset.space.chosen",
} as const;
export type Audience = keyof typeof AUDIENCE_SPACES;

export const isAudience = (visibility: Visibility): visibility is Audience => visibility in AUDIENCE_SPACES;

type Entry = Readonly<Record<string, unknown>>;

/** The writes that make `target` hold exactly `page` and `cards`, given what it holds now. */
function replacement(
  page: Readonly<Record<string, unknown>>,
  cards: ReadonlyMap<string, Readonly<Record<string, unknown>>>,
  held: unknown,
  heldCards: ReadonlySet<string>,
): DocumentWrite[] {
  const writes: DocumentWrite[] = [];
  for (const [rkey, record] of cards) {
    writes.push({ op: heldCards.has(rkey) ? "update" : "create", collection: CARD_COLLECTION, rkey, record });
  }
  for (const rkey of heldCards) if (!cards.has(rkey)) writes.push({ op: "delete", collection: CARD_COLLECTION, rkey });
  writes.push({ op: held === null ? "create" : "update", collection: PAGE_COLLECTION, rkey: MAIN_PAGE, record: page });
  return writes;
}

/**
 * Copies into each audience's space the cards whose level, against the page's `visibility`, is that audience, and
 * empties a space that has none. Answers false when a store could not be read or written; the next save tries again.
 */
export async function publishAudience(
  did: Did,
  visibility: Visibility,
  stores: { readonly private: CardRepo; readonly audiences: Readonly<Record<Audience, CardRepo>> },
): Promise<boolean> {
  let ok = true;
  for (const audience of Object.keys(AUDIENCE_SPACES) as Audience[]) {
    const target = stores.audiences[audience];
    const head = await target.latestCommit(did);
    if (!head.ok) {
      ok = false;
      continue;
    }
    const held = await target.loadPage(did);
    if (!held.ok) {
      ok = false;
      continue;
    }
    const heldCards = new Set(
      ((parsedPage(held.value)?.cards ?? []) as readonly { uri?: string }[]).flatMap((entry) => {
        const ref = entry.uri === undefined ? undefined : cardRef(did, String(entry.uri));
        return ref === undefined ? [] : [ref.rkey];
      }),
    );
    const source = await stores.private.loadPage(did);
    if (!source.ok) return false;
    const entries: readonly Entry[] = ((parsedPage(source.value)?.cards ?? []) as readonly Entry[]).filter(
      (entry) => cardVisibility(visibility, entry.visibility) === audience,
    );
    let writes: DocumentWrite[];
    if (entries.length === 0 && audience !== visibility) {
      if (held.value === null) continue;
      writes = [...heldCards].map((rkey): DocumentWrite => ({ op: "delete", collection: CARD_COLLECTION, rkey }));
      writes.push({ op: "delete", collection: PAGE_COLLECTION, rkey: MAIN_PAGE });
    } else {
      const cards = new Map<string, Readonly<Record<string, unknown>>>();
      for (const entry of entries) {
        const ref = entry.uri === undefined ? undefined : cardRef(did, String(entry.uri));
        if (ref === undefined) continue;
        const card = await stores.private.loadCard(did, ref.rkey);
        if (card.ok) cards.set(ref.rkey, card.value as Readonly<Record<string, unknown>>);
      }
      const base = typeof source.value === "object" && source.value !== null ? (source.value as Entry) : {};
      const page = {
        ...base,
        cards: entries.filter((entry) => {
          const ref = entry.uri === undefined ? undefined : cardRef(did, String(entry.uri));
          return ref !== undefined && cards.has(ref.rkey);
        }),
      };
      writes = replacement(page, cards, held.value, heldCards);
    }
    const written = await target.applyWrites(did, writes, head.cid);
    if (!written.ok) ok = false;
  }
  return ok;
}
