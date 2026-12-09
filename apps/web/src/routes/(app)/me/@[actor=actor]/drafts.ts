import { CARD_TYPES, type CardKind, type CardRules, type CardSize, type Surface } from "@unset-sh/card-grid";
import { type CardBody, type OwnedBody, type OwnedCard, rulesOfKind } from "#lib/card-board/cards.ts";
import { contentOf, type ItemContent, publishedDrafts, sameContent, withPublished } from "#lib/card-board/content.ts";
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

/**
 * A card as the editor holds it: the record it opened from (`rkey`, `cid`, `card` and each `opened…` field) and how it
 * stands now. `card` is what the card held as the owner's read sent it, without its keys and place, which a card of
 * any kind but text is drawn from; a text
 * card's words are `text`, which its editor changes (`opened` and `text` are "" for every other kind). A card whose items
 * the editor changes (content.ts) holds them as they stand now in `content`, which is null for every other kind.
 * `deleted` marks
 * a saved card the next save deletes: it has left the grid, and stays among the drafts until then. The editor keeps
 * its drafts in the page's reading order, which a move rewrites to match the grid.
 */
export type Draft = {
  id: string;
  rkey: string;
  cid: string;
  card: OwnedBody;
  opened: string;
  text: string;
  content: ItemContent | null;
  openedLayout: CardLayout | null;
  layout: CardLayout | null;
  openedSurface: Surface;
  /** The saved card's own level, null following the page; changed only through the card menu, never by a save. */
  visibility: OwnedCard["visibility"] | null;
  surface: Surface;
  deleted: boolean;
};

/** The limits of the draft's card: its kind's, or the loosest for a card of a kind this version does not know. */
export const rulesOf = (draft: Draft): CardRules => rulesOfKind(draft.card.kind);

/**
 * What a save sends for one draft, in reading order; `id` is the draft's. An edit carries a text card's words; a
 * restyle changes only a saved card's surface; a place only orders and lays out a saved card, so a save that moves
 * cards does not carry what they hold; a delete deletes the card. Restyle, place and delete take a card of any kind.
 * A content entry carries a card's items and the rest of what its kind holds: a saved card's with its surface when
 * that changed too, or a new card's, with no rkey or CID, which creates it with its layout and surface.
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
      readonly content: ItemContent;
      readonly layout?: CardLayout;
      readonly surface?: Surface;
    }
  | {
      readonly id: string;
      readonly rkey: string;
      readonly cid: string;
      readonly restyle: true;
      readonly surface: Surface;
      readonly layout?: CardLayout;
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

export function openedDraft({ rkey, cid, layout: stored, visibility, ...card }: OwnedCard): Draft {
  const layout = stored ?? null;
  const surface = card.surface ?? "filled";
  const text = card.kind === "text" ? card.text : "";
  return {
    id: rkey,
    rkey,
    cid,
    card,
    opened: text,
    text,
    content: contentOf(card),
    openedLayout: layout,
    layout,
    openedSurface: surface,
    visibility: visibility ?? null,
    surface,
    deleted: false,
  };
}

/**
 * What a new card of `kind` holds before the member fills it: no words, empty lists, no code, and an article or embed with no
 * address, which its form asks for before it can be saved. A pictures, code or embed card runs to its edge, so it
 * takes the first surface its kind allows (@unset-sh/card-grid CARD_TYPES: outlined), as the API checks.
 */
function emptyBody(kind: CardKind): CardBody {
  switch (kind) {
    case "text":
      return { kind, text: "" };
    case "pictures":
      return { kind, surface: "outlined", images: [] };
    case "links":
      return { kind, items: [] };
    case "contact":
      return { kind, buttons: [] };
    case "code":
      return { kind, surface: "outlined", text: "" };
    case "projects":
      return { kind, items: [] };
    case "skills":
      return { kind, items: [] };
    case "article":
      return { kind, uri: "", title: "" };
    case "embed":
      return { kind, surface: "outlined", uri: "" };
  }
}

/** A card of `kind` (text unless named) not saved yet. */
export function newDraft(id: string, kind: CardKind = "text"): Draft {
  return { ...openedDraft({ ...emptyBody(kind), rkey: "", cid: "" }), id };
}

/**
 * A card of `kind` not saved yet, added after the cards `drafts` already show: at its kind's starting size, in the
 * first free cells after the last one. That place is where it opened, so a save sends it with the card.
 */
export function addedDraft(drafts: readonly Draft[], id: string, kind: CardKind = "text"): Draft {
  const layout = placeAfter(
    shown(drafts).map(({ place }) => place),
    CARD_TYPES[kind].initial,
  );
  return { ...newDraft(id, kind), openedLayout: layout, layout };
}

/**
 * A new article card whose form has not yet given it an address and a title, or an embed card with no address, which
 * the lexicon requires: it is not
 * sent, and closing its form without them takes it away.
 */
export const unfinished = (draft: Draft): boolean =>
  draft.rkey === "" &&
  ((draft.content?.kind === "article" && (draft.content.uri === "" || draft.content.title === "")) ||
    (draft.content?.kind === "embed" && draft.content.uri === ""));

/** A new pictures card with no picture yet: the public page hides it, so a save leaves it out and says so. */
export const emptyPictures = (draft: Draft): boolean =>
  draft.rkey === "" && draft.content?.kind === "pictures" && draft.content.images.length === 0;

/** Whether the draft's items, or what else its content holds, differ from its card's. */
const contentChanged = (draft: Draft): boolean =>
  draft.content !== null && !sameContent(draft.content, contentOf(draft.card));

/**
 * Whether the draft holds anything its card does not: words, items, a surface, a place on the grid or a delete. A new
 * card of a kind with content is itself a change, since a save creates it even with its lists empty; an article whose
 * form has not yet given it an address and a title is not one yet (`unfinished`).
 */
export function edited(draft: Draft): boolean {
  return (
    draft.deleted ||
    (draft.rkey === "" && draft.content !== null && !unfinished(draft)) ||
    draft.text !== draft.opened ||
    contentChanged(draft) ||
    draft.surface !== draft.openedSurface ||
    !sameLayout(draft.layout, draft.openedLayout)
  );
}

/**
 * The drafts once the member discards every change: each saved card back as it opened, deleted ones too, and every
 * card not saved yet gone. Empty when none was saved; the page then starts a new text card, as it does on a page with
 * no cards.
 */
export function draftsAfterDiscard(drafts: readonly Draft[]): Draft[] {
  return drafts
    .filter((draft) => draft.rkey !== "")
    .map((draft) => ({
      ...draft,
      text: draft.opened,
      layout: draft.openedLayout,
      surface: draft.openedSurface,
      content: contentOf(draft.card),
      deleted: false,
    }));
}

/** The drafts on the grid, in reading order. A deleted card has left it. */
export function shown(drafts: readonly Draft[]) {
  return arrange(
    drafts.filter((draft) => !draft.deleted),
    (draft) => draft.layout,
    rulesOf,
  );
}

/**
 * The drafts a page of saved cards opens with, in the desktop board's display order (top row first, then left to
 * right), which is the order a save writes the cards in, whatever order the record held them in.
 */
export function openedDrafts(cards: readonly OwnedCard[]): Draft[] {
  return inDisplayOrder(
    arrange(
      cards,
      (card) => card.layout ?? null,
      (card) => rulesOfKind(card.kind),
    ),
  ).map(({ item }) => openedDraft(item));
}

/** Whether the saved cards among `drafts` stand in another order than in `cards`, the page as it was read. */
function reordered(drafts: readonly Draft[], cards: readonly OwnedCard[]): boolean {
  const held = new Set(cards.map((card) => card.rkey));
  const now = drafts.filter((draft) => !draft.deleted && held.has(draft.rkey)).map((draft) => draft.rkey);
  const kept = new Set(now);
  const was = cards.map((card) => card.rkey).filter((rkey) => kept.has(rkey));
  return now.some((rkey, at) => rkey !== was[at]);
}

/**
 * What a save sends, in reading order. A text card goes as an edit when it is new or its words changed, with its
 * surface when that changed too. A saved card whose content changed goes as a content entry, with its surface when
 * that changed too: the API takes one entry per card in a save (`card_repeated`). Any other saved card whose surface
 * changed goes as a restyle. When any card moved, or
 * the drafts stand in another order than `cards` (the page as it was read) holds them, every other saved card goes as a
 * place, since the page keeps the order of the cards a save names. That way a save writes the page's cards in the
 * drafts' order, the board's display order. A saved card's layout goes only when it changed. A deleted card goes as a
 * delete. Empty words are never sent: an empty new card is not saved, and emptying a card does not delete it, so an
 * emptied card keeps its stored words, and is still restyled and placed. A new card of any other kind goes as a
 * content entry with no rkey or CID, which creates it, its lists possibly empty, with its layout and surface; a new
 * article goes once its form has given it an address and a title (`unfinished`).
 */
export function toSend(drafts: readonly Draft[], cards: readonly OwnedCard[]): Sent[] {
  const anyMoved =
    drafts.some((draft) => !draft.deleted && !sameLayout(draft.layout, draft.openedLayout)) || reordered(drafts, cards);
  const sent: Sent[] = [];
  for (const draft of drafts) {
    const { id, rkey, cid } = draft;
    if (draft.deleted) {
      if (rkey !== "") sent.push({ id, rkey, cid, delete: true });
      continue;
    }
    // A new card's layout always goes, even where it opened (addedDraft).
    const layout =
      draft.layout !== null && (rkey === "" || !sameLayout(draft.layout, draft.openedLayout))
        ? { layout: draft.layout }
        : {};
    const restyled = draft.surface !== draft.openedSurface;
    const words = sentText(draft.text);
    if (draft.card.kind === "text" && words.trim() !== "" && (rkey === "" || words !== draft.opened)) {
      sent.push({ id, rkey, cid, text: words, ...layout, ...(restyled ? { surface: draft.surface } : {}) });
    } else if (rkey === "" && draft.content !== null && !unfinished(draft) && !emptyPictures(draft)) {
      sent.push({ id, rkey, cid, content: draft.content, ...layout, surface: draft.surface });
    } else if (rkey !== "" && draft.content !== null && contentChanged(draft)) {
      sent.push({ id, rkey, cid, content: draft.content, ...layout, ...(restyled ? { surface: draft.surface } : {}) });
    } else if (rkey !== "" && restyled) {
      sent.push({ id, rkey, cid, restyle: true, surface: draft.surface, ...layout });
    } else if (rkey !== "" && anyMoved) {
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
  return relaid(drafts, id, (places, at, rules) => moved(places, at, move, rules));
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
  return relaid(drafts, id, (places, at, rules) => resized(places, at, corner, wider, taller, rules));
}

/** The drafts once the card `id` takes `size` (card-board/layout.ts `sized`), or null when that changes nothing. */
export function draftsAfterSize(drafts: readonly Draft[], id: string, size: CardSize): Draft[] | null {
  return relaid(drafts, id, (places, at, rules) => sized(places, at, size, rules));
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
 * The drafts once `change` lays out the grid again from the card `id`'s place in it, within that card's limits, or
 * null when it changes nothing.
 * Every card takes the place `change` gives it, and the drafts take the grid's order, top row first; the deleted
 * cards, off the grid, come after them.
 */
function relaid(
  drafts: readonly Draft[],
  id: string,
  change: (places: CardLayout[], at: number, rules: CardRules) => CardLayout[] | null,
): Draft[] | null {
  const placed = shown(drafts);
  const at = placed.findIndex(({ item }) => item.id === id);
  const card = placed[at];
  if (card === undefined) return null;
  const next = change(
    placed.map(({ place }) => place),
    at,
    rulesOf(card.item),
  );
  if (next === null) return null;
  const laid = placed.map(({ item, index }) => {
    const place = next[index] as CardLayout;
    return { item: { ...item, layout: place }, index, place };
  });
  return [...inDisplayOrder(laid).map(({ item }) => item), ...drafts.filter((draft) => draft.deleted)];
}

/**
 * The drafts once the card `id` is deleted, or null when no card on the grid has that id. A saved card stays among the
 * drafts, marked, so the next save deletes it; a card never saved just goes. Undo puts back the drafts as they stood
 * before: it is offered only until the next change, so nothing else is lost.
 */
export function draftsAfterDelete(drafts: readonly Draft[], id: string): Draft[] | null {
  const draft = drafts.find((each) => each.id === id);
  if (draft === undefined || draft.deleted) return null;
  return draft.rkey === ""
    ? drafts.filter((each) => each !== draft)
    : drafts.map((each) => (each === draft ? { ...each, deleted: true } : each));
}

/**
 * The drafts once the page's cards reload for any reason other than a save (a theme change, the way back from the
 * public view). A draft with no edits follows its card, and a card no draft holds is added. A draft with edits, a
 * new card and a draft whose card is not in the list stay as they are, so a reload never drops typed words. A page
 * that holds only empty new cards takes the reloaded cards instead.
 */
export function draftsAfterReload(cards: readonly OwnedCard[], drafts: readonly Draft[]): Draft[] {
  const byRkey = new Map(cards.map((card) => [card.rkey, card]));
  const held = new Set(drafts.map((draft) => draft.rkey).filter((rkey) => rkey !== ""));
  const onlyBlank = drafts.every((draft) => draft.rkey === "" && draft.card.kind === "text" && draft.text === "");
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

/** What a card holds apart from its surface, to tell whether a restyle left the rest as it was. */
function heldOf(body: OwnedBody): string {
  const { surface: _surface, ...content } = body;
  return JSON.stringify(content);
}

/**
 * Whether `card` holds the content `sent` sent, each draft it named as the library image it became, and the drafts
 * that became which images (content.ts publishedDrafts).
 */
function holdsSent(
  card: Draft,
  sent: ItemContent,
): { holds: boolean; published: Map<string, { uri: string; cid: string }> } {
  const published = publishedDrafts(sent, card.content);
  return { holds: sameContent(card.content, withPublished(sent, published)), published };
}

/** The draft's content with the drafts a save published as their library images, so a next save sends those. */
const withDraftsPublished = (draft: Draft, published: ReadonlyMap<string, { uri: string; cid: string }>): Draft =>
  draft.content === null || published.size === 0
    ? draft
    : { ...draft, content: withPublished(draft.content, published) };

/** The draft with what of `sent` its reloaded card now holds taken as opened. */
function adopted(draft: Draft, card: OwnedCard, sent: Exclude<Sent, { readonly delete: true }>): Draft {
  let next = draft;
  const read = openedDraft(card);
  const content = "content" in sent ? holdsSent(read, sent.content) : undefined;
  // The card record was written when it holds what was sent under a CID other than the opened one: an edit's words
  // and surface, a content entry's content (its drafts now library images) and surface, or a restyle's surface over
  // what the card held.
  const written =
    "text" in sent
      ? read.card.kind === "text" &&
        read.opened === sent.text &&
        read.openedSurface === (sent.surface ?? draft.openedSurface)
      : "content" in sent
        ? content?.holds === true && read.openedSurface === (sent.surface ?? draft.openedSurface)
        : "restyle" in sent && read.openedSurface === sent.surface && heldOf(read.card) === heldOf(draft.card);
  if (written && card.cid !== draft.cid) {
    next = { ...next, cid: read.cid, card: read.card, opened: read.opened, openedSurface: read.openedSurface };
    // Once published, the content names the library image the draft became, so the next save sends that image and
    // never publishes the draft (which backend keeps until its day is out) a second time.
    if (content !== undefined) next = withDraftsPublished(next, content.published);
  }
  // The page entry was written when the card sits where the save put it.
  if (sent.layout !== undefined && sameLayout(read.openedLayout, sent.layout)) {
    next = { ...next, openedLayout: read.openedLayout };
  }
  return next;
}

/**
 * The drafts once a save has answered and the page has reloaded its cards. `local` is the drafts as they stood when
 * the answer came, `sent` what the save sent for each draft, by draft id, in request order, `deleted` the rkeys the
 * answer says it deleted, and `saved` the cards it says it wrote, by their place in the request.
 *
 * A draft keeps its edits and its id. A deleted card the answer names leaves the page. A draft takes a card's rkey and
 * CID only when that card now holds the words and surface it sent, or it had no edits, and its layout once the card
 * sits where it sent it. A card with the CID the draft opened was not written; one that holds other words was changed
 * elsewhere, so the draft keeps the CID it opened and its next save reports the conflict. Reloaded fields establish
 * the saved baseline. A confirmed create also keeps the answer's rkey and CID if the reload is missing or differs;
 * its fields remain dirty, so a retry updates that identity or conflicts instead of creating another card.
 * The API stores the text it is sent unchanged
 * (apps/api/src/domains/profile/save-document.ts). A new card of another kind takes the rkey `saved` gives its entry,
 * and only when the card there is a new one of its kind holding the content it sent: two new empty cards of one kind
 * hold the same, so only the answer tells them apart, and the card's fields still have to agree. When the answer names
 * none (a conflict, or a commit that may have landed), it takes a card that came back only when that card is the one
 * new card holding what it sent and it was the one draft that sent that, as a text card's words are matched; else it
 * stays new, so its next save never makes a second card from one draft.
 */
export function draftsAfterSave(
  cards: readonly OwnedCard[],
  local: readonly Draft[],
  sent: ReadonlyMap<string, Sent>,
  deleted: ReadonlySet<string>,
  saved: readonly { readonly rkey: string; readonly cid?: string; readonly index: number }[] = [],
): Draft[] {
  const order = [...sent.keys()];
  const confirmedKeys = new Set(saved.map(({ rkey }) => rkey));
  const byRkey = new Map(cards.map((card) => [card.rkey, card]));
  const known = new Set(local.map((draft) => draft.rkey).filter((rkey) => rkey !== ""));
  const created = cards.filter((card) => !known.has(card.rkey));
  // A confirmed create must never become another create just because its reload failed or changed meanwhile.
  // Keep the committed identity, but leave unconfirmed fields dirty so the next write updates or conflicts.
  const acknowledged = (draft: Draft): Draft => {
    const result = saved.find(({ index }) => order[index] === draft.id);
    if (result?.cid === undefined || result.cid === "" || result.rkey === "" || known.has(result.rkey)) return draft;
    const at = created.findIndex((card) => card.rkey === result.rkey);
    if (at >= 0) created.splice(at, 1);
    return { ...draft, rkey: result.rkey, cid: result.cid };
  };
  const drafts = local.flatMap((draft): Draft[] => {
    const what = sent.get(draft.id);
    if (draft.rkey !== "") {
      if (what !== undefined && "delete" in what && deleted.has(draft.rkey)) {
        // Undone while the delete was out: the card is gone, so it stays as a card not saved yet, a text card with its
        // words and any other with its content, which the next save creates again. A card of a kind this version does
        // not know has nothing to make it from, so it goes.
        if (draft.deleted) return [];
        const remade = { layout: draft.layout, surface: draft.surface };
        if (draft.card.kind === "text") return [{ ...newDraft(draft.id), text: draft.text, ...remade }];
        if (draft.card.kind === "unknown" || draft.content === null) return [];
        return [{ ...newDraft(draft.id, draft.card.kind), content: draft.content, ...remade }];
      }
      const card = byRkey.get(draft.rkey);
      if (card === undefined) return [draft];
      if (!edited(draft)) return [{ ...openedDraft(card), id: draft.id }];
      return what === undefined || "delete" in what ? [draft] : [adopted(draft, card, what)];
    }
    if (what !== undefined && "content" in what) {
      const holds = (card: OwnedCard) => holdsSent(openedDraft(card), what.content).holds;
      const rkey = saved.find(({ index }) => order[index] === draft.id)?.rkey;
      let at = rkey === undefined ? -1 : created.findIndex((card) => card.rkey === rkey && holds(card));
      if (rkey === undefined) {
        const alike = created.filter((card) => !confirmedKeys.has(card.rkey) && holds(card));
        const senders = [...sent.values()].filter(
          (entry) => entry.rkey === "" && "content" in entry && sameContent(entry.content, what.content),
        );
        if (alike.length === 1 && senders.length === 1) at = created.indexOf(alike[0] as OwnedCard);
      }
      const [card] = at < 0 ? [] : created.splice(at, 1);
      if (card === undefined) return [acknowledged(draft)];
      const { published } = holdsSent(openedDraft(card), what.content);
      return [withDraftsPublished(createdDraft(draft, card), published)];
    }
    if (what === undefined || !("text" in what)) return [draft];
    const rkey = saved.find(({ index }) => order[index] === draft.id)?.rkey;
    const at = created.findIndex(
      (card) =>
        card.kind === "text" &&
        card.text === what.text &&
        (rkey === undefined ? !confirmedKeys.has(card.rkey) : card.rkey === rkey),
    );
    const [card] = at < 0 ? [] : created.splice(at, 1);
    return card === undefined ? [acknowledged(draft)] : [createdDraft(draft, card)];
  });
  return [...drafts, ...created.map(openedDraft)];
}

/** A new draft once the save created its card: the card's keys and what it holds, as opened, under the draft's edits. */
function createdDraft(draft: Draft, card: OwnedCard): Draft {
  const read = openedDraft(card);
  return {
    ...draft,
    rkey: read.rkey,
    cid: read.cid,
    card: read.card,
    opened: read.opened,
    openedLayout: read.openedLayout,
    openedSurface: read.openedSurface,
    visibility: read.visibility,
  };
}
