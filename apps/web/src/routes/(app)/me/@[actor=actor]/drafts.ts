import type { Surface } from "#lib/card-surface.ts";
import { arrange, type CardLayout, type Move, moved, sameLayout } from "#lib/page-grid.ts";

/**
 * A card as the editor holds it: the record it opened from (`rkey`, `cid` and each `opened…` field) and how it stands
 * now. `deleted` marks a saved card the next save deletes; it stays on the page, with an undo, until then.
 */
export type Draft = {
  id: string;
  rkey: string;
  cid: string;
  opened: string;
  text: string;
  openedLayout: CardLayout | null;
  layout: CardLayout | null;
  openedSurface: Surface;
  surface: Surface;
  deleted: boolean;
};

/** A saved card, as the page's load reads it. */
export type SavedCard = {
  readonly rkey: string;
  readonly cid: string;
  readonly text: string;
  readonly layout?: CardLayout;
  readonly surface?: Surface;
};

/** What a save sends for one draft, in the order the page shows them; `id` is the draft's. */
export type Sent =
  | {
      readonly id: string;
      readonly rkey: string;
      readonly cid: string;
      readonly text: string;
      readonly layout?: CardLayout | null;
      readonly surface?: Surface;
    }
  | { readonly id: string; readonly rkey: string; readonly cid: string; readonly delete: true };

/** What a save sends for a card, once the action has read it: line ends become `\n`. */
export function sentText(text: string): string {
  return text.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
}

export function openedDraft(card: SavedCard): Draft {
  const layout = card.layout ?? null;
  const surface = card.surface ?? "filled";
  return {
    id: card.rkey,
    rkey: card.rkey,
    cid: card.cid,
    opened: card.text,
    text: card.text,
    openedLayout: layout,
    layout,
    openedSurface: surface,
    surface,
    deleted: false,
  };
}

/** A card not saved yet. */
export function newDraft(id: string): Draft {
  return { ...openedDraft({ rkey: "", cid: "", text: "" }), id };
}

/** Whether the draft holds anything its card does not: words, a surface, a place on the grid or a delete. */
export function edited(draft: Draft): boolean {
  return (
    draft.deleted ||
    draft.text !== draft.opened ||
    draft.surface !== draft.openedSurface ||
    !sameLayout(draft.layout, draft.openedLayout)
  );
}

/** The drafts as the page shows them: on the grid, top row first, deleted ones in the place they held. */
export function shown(drafts: readonly Draft[]) {
  return arrange(drafts, (draft) => draft.layout);
}

/**
 * What a save sends. A card is sent when its words or surface changed, or it is new; when any card moved, every card
 * is sent, in the order the page shows them, since the page keeps the order of the cards a save names. A layout or
 * surface is sent only when it changed. A deleted card is sent as a delete. A card with no words is not sent: an empty
 * card is not saved, and emptying a card does not delete it.
 */
export function toSend(drafts: readonly Draft[]): Sent[] {
  const anyMoved = drafts.some((draft) => !draft.deleted && !sameLayout(draft.layout, draft.openedLayout));
  const sent: Sent[] = [];
  for (const { item: draft } of shown(drafts)) {
    if (draft.deleted || draft.text.trim() === "") continue;
    const layoutChanged = !sameLayout(draft.layout, draft.openedLayout);
    const surfaceChanged = draft.surface !== draft.openedSurface;
    if (!(anyMoved || draft.rkey === "" || draft.text !== draft.opened || surfaceChanged)) continue;
    sent.push({
      id: draft.id,
      rkey: draft.rkey,
      cid: draft.cid,
      text: sentText(draft.text),
      ...(layoutChanged ? { layout: draft.layout } : {}),
      ...(surfaceChanged ? { surface: draft.surface } : {}),
    });
  }
  for (const draft of drafts) {
    if (draft.deleted && draft.rkey !== "") sent.push({ id: draft.id, rkey: draft.rkey, cid: draft.cid, delete: true });
  }
  return sent;
}

/**
 * Each card's layout once the card `id` makes `move` (page-grid.ts `moved`), by draft id: every card the page shows
 * gets the place it is drawn at, so the grid saves as it looks. Null when the move changes nothing.
 */
export function layoutsAfterMove(
  drafts: readonly Draft[],
  id: string,
  move: Move,
): ReadonlyMap<string, CardLayout> | null {
  const placed = shown(drafts);
  const next = moved(
    placed.map(({ place }) => place),
    placed.findIndex(({ item }) => item.id === id),
    move,
  );
  if (next === null) return null;
  return new Map(placed.map(({ item }, at) => [item.id, next[at] as CardLayout]));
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
          const card = draft.rkey === "" || edited(draft) ? undefined : byRkey.get(draft.rkey);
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

/** The draft with what of `sent` its reloaded card now holds taken as opened. */
function adopted(draft: Draft, card: SavedCard, sent: Exclude<Sent, { readonly delete: true }>): Draft {
  let next = draft;
  const surface = card.surface ?? "filled";
  // The card record (words and surface) was written when it holds what was sent under a CID other than the opened one.
  if (card.cid !== draft.cid && card.text === sent.text && surface === (sent.surface ?? draft.openedSurface)) {
    next = { ...next, cid: card.cid, opened: card.text, openedSurface: surface };
  }
  // The page entry was written when the card sits where the save put it.
  if (sent.layout !== undefined && sameLayout(card.layout ?? null, sent.layout)) {
    next = { ...next, openedLayout: card.layout ?? null };
  }
  return next;
}

/**
 * The drafts once a save has answered and the page has reloaded its cards. `local` is the drafts as they stood when
 * the answer came, `sent` what the save sent for each draft, by draft id, and `deleted` the rkeys the answer says it
 * deleted.
 *
 * A draft keeps its edits and its id. A deleted card the answer names leaves the page. A draft takes a card's rkey and
 * CID only when that card now holds the words and surface it sent, or it had no edits, and its layout once the card
 * sits where it sent it. A card with the CID the draft opened was not written; one that holds other words was changed
 * elsewhere, so the draft keeps the CID it opened and its next save reports the conflict. The card's own fields are
 * the evidence, so no position in the answer is trusted. The API stores the text it is sent unchanged
 * (apps/api/src/domains/profile/save-document.ts).
 */
export function draftsAfterSave(
  cards: readonly SavedCard[],
  local: readonly Draft[],
  sent: ReadonlyMap<string, Sent>,
  deleted: ReadonlySet<string>,
): Draft[] {
  const byRkey = new Map(cards.map((card) => [card.rkey, card]));
  const known = new Set(local.map((draft) => draft.rkey).filter((rkey) => rkey !== ""));
  const created = cards.filter((card) => !known.has(card.rkey));
  const drafts = local.flatMap((draft): Draft[] => {
    const what = sent.get(draft.id);
    if (draft.rkey !== "") {
      if (draft.deleted && what !== undefined && "delete" in what && deleted.has(draft.rkey)) return [];
      const card = byRkey.get(draft.rkey);
      if (card === undefined) return [draft];
      if (!edited(draft)) return [{ ...openedDraft(card), id: draft.id }];
      return what === undefined || "delete" in what ? [draft] : [adopted(draft, card, what)];
    }
    if (what === undefined || "delete" in what) return [draft];
    const at = created.findIndex((card) => card.text === what.text);
    const [card] = at < 0 ? [] : created.splice(at, 1);
    if (card === undefined) return [draft];
    return [
      {
        ...draft,
        rkey: card.rkey,
        cid: card.cid,
        opened: card.text,
        openedLayout: card.layout ?? null,
        openedSurface: card.surface ?? "filled",
      },
    ];
  });
  return [...drafts, ...created.map(openedDraft)];
}
