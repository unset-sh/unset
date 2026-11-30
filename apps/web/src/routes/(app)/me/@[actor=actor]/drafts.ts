/** A card as the editor holds it: the record it opened from (`rkey`, `cid`, `opened`) and the words in it now. */
export type Draft = { id: string; rkey: string; cid: string; opened: string; text: string };

/** A saved card, as the page's load reads it. */
export type SavedCard = { readonly rkey: string; readonly cid: string; readonly text: string };

/** What a save sends for a card, once the action has read it: line ends become `\n`. */
export function sentText(text: string): string {
  return text.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
}

export function openedDraft(card: SavedCard): Draft {
  return { id: card.rkey, rkey: card.rkey, cid: card.cid, opened: card.text, text: card.text };
}

/**
 * The drafts once the page's cards reload for any reason other than a save (a theme change, the way back from the
 * public view). A draft with no edits follows its card, and a card no draft holds is added. A draft with edits, a
 * new card and a draft whose card is not in the list stay as they are, so a reload never drops typed words. A page
 * that holds only empty new cards takes the reloaded cards instead.
 */
export function draftsAfterReload(cards: readonly SavedCard[], drafts: readonly Draft[]): Draft[] {
  const byRkey = new Map(cards.map((card) => [card.rkey, card]));
  const held = new Set(drafts.map((draft) => draft.rkey).filter((rkey) => rkey !== ""));
  const onlyBlank = drafts.every((draft) => draft.rkey === "" && draft.text === "");
  const kept =
    onlyBlank && cards.length > 0
      ? []
      : drafts.map((draft) => {
          const card = draft.rkey === "" || draft.text !== draft.opened ? undefined : byRkey.get(draft.rkey);
          return card === undefined ? draft : { ...openedDraft(card), id: draft.id };
        });
  return [...kept, ...cards.filter((card) => !held.has(card.rkey)).map(openedDraft)];
}

/**
 * The bytes the save request's body takes: SvelteKit 3.2.0's enhance sends the form as
 * application/x-www-form-urlencoded (src/runtime/app/forms/client.js, `new URLSearchParams(form_data)`), and the gate
 * measures its declared length against the route's `maxBody` (hooks.server.ts, requestProblem).
 */
export function saveBytes(form: FormData): number {
  const body = new URLSearchParams();
  for (const [name, value] of form) if (typeof value === "string") body.append(name, value);
  return new TextEncoder().encode(body.toString()).length;
}

/**
 * The drafts once a save has answered and the page has reloaded its cards. `local` is the drafts as they stood when
 * the answer came, `sent` the words each sent draft carried, by draft id.
 *
 * A draft keeps its words and its id. It takes a card's rkey and CID only when that card now holds the words it sent,
 * or it had no edits. A card with the CID the draft opened was not written, so the draft stays as it was; one that
 * holds other words was changed elsewhere, so the draft keeps the CID it opened and its next save reports the
 * conflict. The card's own text is the evidence, so no position in the answer is trusted. The API stores the text it
 * is sent unchanged (apps/api/src/domains/profile/save-document.ts).
 */
export function draftsAfterSave(
  cards: readonly SavedCard[],
  local: readonly Draft[],
  sent: ReadonlyMap<string, string>,
): Draft[] {
  const byRkey = new Map(cards.map((card) => [card.rkey, card]));
  const known = new Set(local.map((draft) => draft.rkey).filter((rkey) => rkey !== ""));
  const created = cards.filter((card) => !known.has(card.rkey));
  const drafts = local.map((draft): Draft => {
    const words = sent.get(draft.id);
    if (draft.rkey !== "") {
      const card = byRkey.get(draft.rkey);
      if (card === undefined || card.cid === draft.cid) return draft;
      if (draft.text === draft.opened) return { ...openedDraft(card), id: draft.id };
      if (words !== undefined && card.text === words) return { ...draft, cid: card.cid, opened: card.text };
      return draft;
    }
    if (words === undefined) return draft;
    const at = created.findIndex((card) => card.text === words);
    const [card] = at < 0 ? [] : created.splice(at, 1);
    return card === undefined ? draft : { ...draft, rkey: card.rkey, cid: card.cid, opened: card.text };
  });
  return [...drafts, ...created.map(openedDraft)];
}
