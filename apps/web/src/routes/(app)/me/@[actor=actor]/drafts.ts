import { CARD_TYPES, type CardSize } from "#lib/card-board/card-types.ts";
import { stepsFor } from "#lib/card-board/drag.ts";
import {
  arrange,
  type CardLayout,
  type Corner,
  inDisplayOrder,
  type Move,
  moved,
  placeAfter,
  resized,
  sameLayout,
  sized,
} from "#lib/card-board/layout.ts";
import type { Surface } from "#lib/card-surface.ts";

/** Every card the editor holds is a text card so far. */
const TEXT = CARD_TYPES.text;

/**
 * A card as the editor holds it: the record it opened from (`rkey`, `cid` and each `opened…` field) and how it stands
 * now. `deleted` marks a saved card the next save deletes: it has left the grid, and stays among the drafts until then.
 * The editor keeps its drafts in the page's reading order, which a move rewrites to match the grid.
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

/**
 * What a save sends for one draft, in reading order; `id` is the draft's. An edit carries words; a place only orders
 * and lays out a saved card, so a save that moves cards does not carry their words; a delete deletes the card.
 */
export type Sent =
  | {
      readonly id: string;
      readonly rkey: string;
      readonly cid: string;
      readonly text: string;
      readonly layout?: CardLayout;
      readonly surface?: Surface;
    }
  | {
      readonly id: string;
      readonly rkey: string;
      readonly cid: string;
      readonly place: true;
      readonly layout?: CardLayout;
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

/**
 * A card not saved yet, added after the cards `drafts` already show: at a text card's starting size, in the first free
 * cells after the last one. That place is where it opened, so adding a card is not itself a change to save, and a
 * save sends it with the card.
 */
export function addedDraft(drafts: readonly Draft[], id: string): Draft {
  const layout = placeAfter(
    shown(drafts).map(({ place }) => place),
    TEXT.initial,
  );
  return { ...newDraft(id), openedLayout: layout, layout };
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

/** The drafts on the grid, in reading order. A deleted card has left it. */
export function shown(drafts: readonly Draft[]) {
  return arrange(
    drafts.filter((draft) => !draft.deleted),
    (draft) => draft.layout,
    () => TEXT,
  );
}

/**
 * The drafts a page of saved cards opens with, in the desktop board's display order (top row first, then left to
 * right), which is the order a save writes the cards in, whatever order the record held them in.
 */
export function openedDrafts(cards: readonly SavedCard[]): Draft[] {
  return inDisplayOrder(
    arrange(
      cards,
      (card) => card.layout ?? null,
      () => TEXT,
    ),
  ).map(({ item }) => openedDraft(item));
}

/** Whether the saved cards among `drafts` stand in another order than in `cards`, the page as it was read. */
function reordered(drafts: readonly Draft[], cards: readonly SavedCard[]): boolean {
  const held = new Set(cards.map((card) => card.rkey));
  const now = drafts.filter((draft) => !draft.deleted && held.has(draft.rkey)).map((draft) => draft.rkey);
  const kept = new Set(now);
  const was = cards.map((card) => card.rkey).filter((rkey) => kept.has(rkey));
  return now.some((rkey, at) => rkey !== was[at]);
}

/**
 * What a save sends, in reading order. A card goes as an edit when its words or surface changed, or it is new; when
 * any card moved, or the drafts stand in another order than `cards` (the page as it was read) holds them, every other
 * saved card goes as a place, since the page keeps the order of the cards a save names. That way a save writes the
 * page's cards in the drafts' order, the board's display order. A saved card's layout or surface goes only when it
 * changed. A deleted card goes as a delete. Empty words are never sent: an empty card is not saved, and emptying a
 * card does not delete it, so an emptied card's change of surface keeps its stored words, and a move still places it.
 */
export function toSend(drafts: readonly Draft[], cards: readonly SavedCard[]): Sent[] {
  const anyMoved =
    drafts.some((draft) => !draft.deleted && !sameLayout(draft.layout, draft.openedLayout)) || reordered(drafts, cards);
  const sent: Sent[] = [];
  for (const draft of drafts) {
    const { id, rkey, cid } = draft;
    if (draft.deleted) {
      if (rkey !== "") sent.push({ id, rkey, cid, delete: true });
      continue;
    }
    const words = draft.text.trim() === "" ? draft.opened : sentText(draft.text);
    // A new card's layout always goes, even where it opened (addedDraft).
    const layout =
      draft.layout !== null && (rkey === "" || !sameLayout(draft.layout, draft.openedLayout))
        ? { layout: draft.layout }
        : {};
    const surface = draft.surface !== draft.openedSurface ? { surface: draft.surface } : {};
    if (words.trim() === "") continue;
    if (rkey === "" || words !== draft.opened || "surface" in surface) {
      sent.push({ id, rkey, cid, text: words, ...layout, ...surface });
    } else if (anyMoved) {
      sent.push({ id, rkey, cid, place: true, ...layout });
    }
  }
  return sent;
}

/**
 * The drafts once the card `id` makes `move` (card-board/layout.ts `moved`), or null when the move changes nothing.
 * Every card takes the place it is drawn at, so the grid saves as it looks, and the drafts take the grid's order, top
 * row first, so the reading order a narrow screen and a save use is the order the wide grid shows.
 */
export function draftsAfterMove(drafts: readonly Draft[], id: string, move: Move): Draft[] | null {
  return relaid(drafts, id, (places, at) => moved(places, at, move, TEXT));
}

/**
 * The drafts once the card `id` is resized from its `corner`, `wider` columns and `taller` rows larger (card-board/
 * layout.ts `resized`), or null when that changes nothing. The cards it covers move down, as after a move.
 */
export function draftsAfterResize(
  drafts: readonly Draft[],
  id: string,
  corner: Corner,
  wider: number,
  taller: number,
): Draft[] | null {
  return relaid(drafts, id, (places, at) => resized(places, at, corner, wider, taller, TEXT));
}

/** The drafts once the card `id` takes `size` (card-board/layout.ts `sized`), or null when that changes nothing. */
export function draftsAfterSize(drafts: readonly Draft[], id: string, size: CardSize): Draft[] | null {
  return relaid(drafts, id, (places, at) => sized(places, at, size, TEXT));
}

/**
 * The drafts once the card `id` is dragged `across` columns and `down` rows: the moves Alt and the arrows make, one
 * cell at a time, so a drag lands where the same keys would. Null when no step changes anything.
 */
export function draftsAfterDrag(drafts: readonly Draft[], id: string, across: number, down: number): Draft[] | null {
  let next: Draft[] | null = null;
  for (const step of stepsFor(across, down)) next = draftsAfterMove(next ?? drafts, id, step) ?? next;
  return next;
}

/**
 * The drafts once `change` lays out the grid again from the card `id`'s place in it, or null when it changes nothing.
 * Every card takes the place `change` gives it, and the drafts take the grid's order, top row first; the deleted
 * cards, off the grid, come after them.
 */
function relaid(
  drafts: readonly Draft[],
  id: string,
  change: (places: CardLayout[], at: number) => CardLayout[] | null,
): Draft[] | null {
  const placed = shown(drafts);
  const next = change(
    placed.map(({ place }) => place),
    placed.findIndex(({ item }) => item.id === id),
  );
  if (next === null) return null;
  const laid = placed.map(({ item, index }) => {
    const place = next[index] as CardLayout;
    return { item: { ...item, layout: place }, index, place };
  });
  return [...inDisplayOrder(laid).map(({ item }) => item), ...drafts.filter((draft) => draft.deleted)];
}

/** A deleted card as Undo brings it back: the draft as it stood, and where it stood among the drafts. */
export type Deleted = { readonly draft: Draft; readonly at: number };

/**
 * The drafts once the card `id` is deleted, and what Undo needs to bring it back; null when no card on the grid has
 * that id. A saved card stays among the drafts, marked, so the next save deletes it; a card never saved just goes.
 */
export function draftsAfterDelete(drafts: readonly Draft[], id: string): { drafts: Draft[]; deleted: Deleted } | null {
  const at = drafts.findIndex((draft) => draft.id === id);
  const draft = drafts[at];
  if (draft === undefined || draft.deleted) return null;
  const next =
    draft.rkey === ""
      ? drafts.filter((each) => each !== draft)
      : drafts.map((each) => (each === draft ? { ...each, deleted: true } : each));
  return { drafts: next, deleted: { draft, at } };
}

/**
 * The drafts once Undo brings `deleted` back as it stood: a saved card is no longer marked, and a card never saved
 * goes back where it was among the drafts. Undo is offered only until the next change, so its place is still free.
 */
export function draftsAfterUndo(drafts: readonly Draft[], { draft, at }: Deleted): Draft[] {
  if (drafts.some((each) => each.id === draft.id)) return drafts.map((each) => (each.id === draft.id ? draft : each));
  return [...drafts.slice(0, at), draft, ...drafts.slice(at)];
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
  if (
    "text" in sent &&
    card.cid !== draft.cid &&
    card.text === sent.text &&
    surface === (sent.surface ?? draft.openedSurface)
  ) {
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
      if (what !== undefined && "delete" in what && deleted.has(draft.rkey)) {
        // Undone while the delete was out: the card is gone, so the words stay as a card not saved yet.
        if (draft.deleted) return [];
        return [{ ...newDraft(draft.id), text: draft.text, layout: draft.layout, surface: draft.surface }];
      }
      const card = byRkey.get(draft.rkey);
      if (card === undefined) return [draft];
      if (!edited(draft)) return [{ ...openedDraft(card), id: draft.id }];
      return what === undefined || "delete" in what ? [draft] : [adopted(draft, card, what)];
    }
    if (what === undefined || !("text" in what)) return [draft];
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
