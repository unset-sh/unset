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
import { newRecordKey } from "../record-key.ts";

/**
 * A card as the editor holds it: the record it opened from (`rkey`, `cid`, `card`, `opened…`) and how it stands now.
 * `deleted` marks a saved card the next save deletes. See "Drafts and saves" in docs/site/profile-editor.md.
 */
export type Draft = {
  id: string;
  /** The record key the card has, or will have: a new card's is chosen when it is made, so each save names one record. */
  key: string;
  /** The key of the saved card; "" until one is known to be saved. */
  rkey: string;
  cid: string;
  card: OwnedBody;
  opened: string;
  text: string;
  /**
   * The version (CID) of each picture the card's text ever listed here, by address: the text names no version, and a
   * save may put back only the one the member had.
   */
  pictures: Readonly<Record<string, string>>;
  content: ItemContent | null;
  openedLayout: CardLayout | null;
  layout: CardLayout | null;
  openedSurface: Surface;
  /** The saved card's own level, null following the page; changed only through the card menu, never by a save. */
  visibility: OwnedCard["visibility"] | null;
  /** A change to fewer people that is in effect but not over (OwnedCard); null once it is. */
  unfinished: OwnedCard["unfinished"] | null;
  /** The unfinished change is a deletion the member asked for before. */
  deleting: boolean;
  /** The member's server was put back to an earlier state, and what they closed or deleted is there again. */
  putBack: boolean;
  surface: Surface;
  deleted: boolean;
};

/** The limits of the draft's card: its kind's, or the loosest for a card of a kind this version does not know. */
export const rulesOf = (draft: Draft): CardRules => rulesOfKind(draft.card.kind);

export type PictureVersion = { readonly uri: string; readonly cid: string };

/** What a save sends for one draft (`id` is the draft's): an edit, a content entry, a restyle, a place or a delete. */
export type Sent =
  | {
      readonly id: string;
      readonly rkey: string;
      readonly cid: string;
      /** The record key a new card is made with. */
      readonly key?: string;
      readonly text: string;
      /** The versions of the pictures the text shows. */
      readonly pictures?: readonly PictureVersion[];
      readonly layout?: CardLayout;
      readonly from?: readonly (CardLayout | null)[];
      readonly surface?: Surface;
    }
  | {
      readonly id: string;
      readonly rkey: string;
      readonly cid: string;
      readonly key?: string;
      readonly content: ItemContent;
      readonly layout?: CardLayout;
      readonly from?: readonly (CardLayout | null)[];
      readonly surface?: Surface;
    }
  | {
      readonly id: string;
      readonly rkey: string;
      readonly cid: string;
      readonly restyle: true;
      readonly surface: Surface;
      readonly layout?: CardLayout;
      readonly from?: readonly (CardLayout | null)[];
    }
  | {
      readonly id: string;
      readonly rkey: string;
      readonly cid: string;
      readonly place: true;
      readonly layout?: CardLayout;
      readonly from?: readonly (CardLayout | null)[];
    }
  | { readonly id: string; readonly rkey: string; readonly cid: string; readonly delete: true };

/** What a save sends for a card, once the action has read it: line ends become `\n`. */
export function sentText(text: string): string {
  return text.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
}

export function openedDraft({
  rkey,
  cid,
  layout: stored,
  visibility,
  unfinished,
  deleting,
  putBack,
  ...card
}: OwnedCard): Draft {
  const layout = stored ?? null;
  const surface = card.surface ?? "filled";
  const text = card.kind === "text" ? card.text : "";
  return {
    id: rkey,
    key: rkey,
    rkey,
    cid,
    card,
    opened: text,
    text,
    pictures: Object.fromEntries(
      (card.kind === "text" ? (card.images ?? []) : []).map(({ image }) => [image.uri, image.cid]),
    ),
    content: contentOf(card),
    openedLayout: layout,
    layout,
    openedSurface: surface,
    visibility: visibility ?? null,
    unfinished: unfinished ?? null,
    deleting: deleting === true,
    putBack: putBack === true,
    surface,
    deleted: false,
  };
}

/** `read`, the card as it was read again, in the place of `draft`, whose words may still be put back. */
const readAgain = (draft: Draft, read: Draft): Draft => ({
  ...read,
  id: draft.id,
  pictures: { ...draft.pictures, ...read.pictures },
});

/** The most pictures a text may show (sh.unset.md.defs#document `images`). */
const MOST_PICTURES = 100;

/**
 * The version of each picture `words` may show: the one `draft` had, else the one that the other drafts had, as words are
 * moved between cards. One that they had different versions of is left out, and the save then refuses it.
 */
function versionsIn(words: string, draft: Draft, drafts: readonly Draft[]): { pictures?: PictureVersion[] } {
  const known = new Map<string, string | null>();
  for (const other of drafts)
    for (const [uri, cid] of Object.entries(other.pictures))
      known.set(uri, (known.get(uri) ?? cid) === cid && known.get(uri) !== null ? cid : null);
  for (const [uri, cid] of Object.entries(draft.pictures)) known.set(uri, cid);
  const pictures = [...known].flatMap(([uri, cid]) => (cid !== null && words.includes(uri) ? [{ uri, cid }] : []));
  return pictures.length === 0 ? {} : { pictures: pictures.slice(0, MOST_PICTURES) };
}

/**
 * What a new card of `kind` holds before it is filled. Pictures, code and embed cards take the surface `outlined`,
 * the first their kind allows.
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
  return { ...openedDraft({ ...emptyBody(kind), rkey: "", cid: "" }), id, key: newRecordKey() };
}

/**
 * A card of `kind` not saved yet, at its kind's starting size in the first free cells after the cards `drafts` show.
 */
export function addedDraft(drafts: readonly Draft[], id: string, kind: CardKind = "text"): Draft {
  const layout = placeAfter(
    shown(drafts).map(({ place }) => place),
    CARD_TYPES[kind].initial,
  );
  return { ...newDraft(id, kind), openedLayout: layout, layout };
}

/** A new article without an address and title, or embed without an address (the lexicon requires them): not sent. */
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

/** Whether the draft holds anything its card does not. A new card with content counts, unless it is `unfinished`. */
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

/** The drafts once every change is discarded: saved cards as they opened, deleted ones restored, new cards gone. */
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

/** The drafts a page of saved cards opens with, in the desktop board's display order, which a save writes in. */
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

/** Whether a saved text card's words were all cleared: it goes, as a delete would. */
export const cleared = (draft: Draft): boolean =>
  draft.card.kind === "text" && draft.rkey !== "" && !draft.deleted && sentText(draft.text).trim() === "";

/** Whether the draft's words, content or surface stand as they opened although `sent` changed them. */
const recordPutBack = (draft: Draft, sent: Sent): boolean =>
  ("text" in sent && draft.text === draft.opened) ||
  ("content" in sent && !contentChanged(draft)) ||
  ("surface" in sent && sent.surface !== undefined && draft.surface === draft.openedSurface);

/**
 * Whether the draft stands as it opened in something `sent` changed: put back after the submit, so it differs from what
 * that save writes although it holds no edit of the card it opened.
 */
export function putBack(draft: Draft, sent: Sent | undefined): boolean {
  if (sent === undefined || draft.rkey === "") return false;
  if ("delete" in sent) return !draft.deleted && !cleared(draft);
  return recordPutBack(draft, sent) || (sent.layout !== undefined && sameLayout(draft.layout, draft.openedLayout));
}

/** The cells each card on the grid takes, by draft id. */
const placesOf = (drafts: readonly Draft[]): ReadonlyMap<string, CardLayout> =>
  new Map(shown(drafts).map(({ item, place }) => [item.id, place]));

/** Where a saved card may be: where it opened, and where a save with no answer yet (`was`) may have put it. */
function knownPlaces(draft: Draft, was: Sent | undefined): readonly (CardLayout | null)[] {
  const put = was !== undefined && "layout" in was ? was.layout : undefined;
  return put === undefined || sameLayout(put, draft.openedLayout) ? [draft.openedLayout] : [draft.openedLayout, put];
}

/**
 * What a save sends, in reading order, chosen per draft as the "How a save maps to the API" table describes. `out` is
 * what a save with no answer yet sent: it may be written, so each thing it changed goes again as it stands now.
 */
export function toSend(
  drafts: readonly Draft[],
  cards: readonly OwnedCard[],
  out: ReadonlyMap<string, Sent> = new Map(),
): Sent[] {
  const anyMoved =
    drafts.some((draft) => !draft.deleted && !sameLayout(draft.layout, draft.openedLayout)) ||
    reordered(drafts, cards) ||
    [...out.values()].some((entry) => "place" in entry || ("layout" in entry && entry.layout !== undefined));
  const places = out.size === 0 ? null : placesOf(drafts);
  const sent: Sent[] = [];
  for (const draft of drafts) {
    const { id, rkey, cid } = draft;
    if (draft.deleted || cleared(draft)) {
      if (rkey !== "") sent.push({ id, rkey, cid, delete: true });
      continue;
    }
    const was = rkey === "" ? undefined : out.get(id);
    const replaced = was !== undefined && "layout" in was && was.layout !== undefined;
    const place = draft.layout ?? (replaced ? (places?.get(id) ?? null) : null);
    // A new card's layout goes even where it opened.
    const layout =
      place !== null && (rkey === "" || replaced || !sameLayout(draft.layout, draft.openedLayout))
        ? { layout: place, ...(rkey === "" ? {} : { from: knownPlaces(draft, was) }) }
        : {};
    const restyled =
      draft.surface !== draft.openedSurface || (was !== undefined && "surface" in was && was.surface !== undefined);
    const named = rkey === "" ? { key: draft.key } : {};
    const words = sentText(draft.text);
    const reworded = rkey === "" || words !== draft.opened || (was !== undefined && "text" in was);
    if (draft.card.kind === "text" && words.trim() !== "" && reworded) {
      const versions = versionsIn(words, draft, drafts);
      const surface = restyled ? { surface: draft.surface } : {};
      sent.push({ id, rkey, cid, ...named, text: words, ...versions, ...layout, ...surface });
    } else if (rkey === "" && draft.content !== null && !unfinished(draft) && !emptyPictures(draft)) {
      sent.push({ id, rkey, cid, ...named, content: draft.content, ...layout, surface: draft.surface });
    } else if (
      rkey !== "" &&
      draft.content !== null &&
      (contentChanged(draft) || (was !== undefined && "content" in was))
    ) {
      sent.push({ id, rkey, cid, content: draft.content, ...layout, ...(restyled ? { surface: draft.surface } : {}) });
    } else if (rkey !== "" && restyled) {
      sent.push({ id, rkey, cid, restyle: true, surface: draft.surface, ...layout });
    } else if (rkey !== "" && (anyMoved || (was !== undefined && "delete" in was))) {
      sent.push({ id, rkey, cid, place: true, ...layout });
    }
  }
  return sent;
}

/**
 * The drafts once the card `id` makes `move` (layout.ts `moved`), or null when nothing changes. They take the grid's
 * order.
 */
export function draftsAfterMove(drafts: readonly Draft[], id: string, move: Move): Draft[] | null {
  return relaid(drafts, id, (places, at, rules) => moved(places, at, move, rules));
}

/** The drafts once the card `id` is resized from its `corner` (layout.ts `resized`), or null when nothing changes. */
export function draftsAfterResize(
  drafts: readonly Draft[],
  id: string,
  corner: Corner,
  wider: number,
  taller: number,
): Draft[] | null {
  return relaid(drafts, id, (places, at, rules) => resized(places, at, corner, wider, taller, rules));
}

/** The drafts once the card `id` takes `size` (layout.ts `sized`), or null when nothing changes. */
export function draftsAfterSize(drafts: readonly Draft[], id: string, size: CardSize): Draft[] | null {
  return relaid(drafts, id, (places, at, rules) => sized(places, at, size, rules));
}

/**
 * The drafts once the card `id` is dragged `across` columns and `down` rows, one cell at a time as the arrow keys do.
 */
export function draftsAfterDrag(drafts: readonly Draft[], id: string, across: number, down: number): Draft[] | null {
  let next: Draft[] | null = null;
  for (const step of stepsFor(across, down)) next = draftsAfterMove(next ?? drafts, id, step) ?? next;
  return next;
}

/** Lays the grid out again with `change` from the card `id`'s place; deleted cards, off the grid, come last. */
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

/** The drafts once the card `id` is deleted, or null when no card on the grid has it. A saved card stays, marked. */
export function draftsAfterDelete(drafts: readonly Draft[], id: string): Draft[] | null {
  const draft = drafts.find((each) => each.id === id);
  if (draft === undefined || draft.deleted) return null;
  return draft.rkey === ""
    ? drafts.filter((each) => each !== draft)
    : drafts.map((each) => (each === draft ? { ...each, deleted: true } : each));
}

/**
 * The drafts once the cards reload for a reason other than a save: unedited drafts follow their card; edits are kept.
 */
export function draftsAfterReload(cards: readonly OwnedCard[], drafts: readonly Draft[]): Draft[] {
  const byRkey = new Map(cards.map((card) => [card.rkey, card]));
  const held = new Set(drafts.map((draft) => draft.key));
  const onlyBlank = drafts.every((draft) => draft.rkey === "" && draft.card.kind === "text" && draft.text === "");
  const kept =
    onlyBlank && cards.length > 0
      ? []
      : drafts.map((draft) => {
          const card = draft.rkey === "" || edited(draft) ? undefined : byRkey.get(draft.rkey);
          return card === undefined ? draft : readAgain(draft, openedDraft(card));
        });
  return [...kept, ...cards.filter((card) => !held.has(card.rkey)).map(openedDraft)];
}

/** The drafts with each saved card's own level, and whether it is still moving there, as the page was just read. */
export function draftsAtLevels(cards: readonly OwnedCard[], drafts: readonly Draft[]): Draft[] {
  const byRkey = new Map(cards.map((card) => [card.rkey, card]));
  return drafts.map((draft) => {
    const card = byRkey.get(draft.rkey);
    if (card === undefined) return draft;
    const moved = draft.unfinished === "moving" && card.unfinished === undefined;
    return { ...draft, visibility: card.visibility ?? null, ...(moved ? { unfinished: null, deleting: false } : {}) };
  });
}

/** The bytes the save request's body takes: enhance sends the form urlencoded, and the gate measures that length. */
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

/** Whether `card` holds the content `sent` sent, with each draft as the library image it became (`publishedDrafts`). */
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

/**
 * Whether `card`, found at the key of a new card that a save sent as `sent`, is as that save wrote it. The key says it
 * is the same card; this says nobody changed it since.
 */
const asCreated = (card: OwnedCard, sent: Extract<Sent, { text: string } | { content: ItemContent }>): boolean => {
  const read = openedDraft(card);
  return (
    read.openedSurface === (sent.surface ?? "filled") &&
    ("text" in sent ? read.card.kind === "text" && read.opened === sent.text : holdsSent(read, sent.content).holds)
  );
};

/** `card` as the save that sent `sent` wrote it under `cid`, for an answer that came without a reload to read it from. */
function cardAsSent(card: OwnedCard, sent: Exclude<Sent, { readonly delete: true }>, cid: string): OwnedCard {
  const { rkey, layout, visibility, unfinished: change, ...body } = card;
  const held = "text" in sent ? { ...body, text: sent.text } : "content" in sent ? sent.content : body;
  const surface = ("surface" in sent ? sent.surface : undefined) ?? card.surface;
  return {
    ...held,
    ...(surface === undefined ? {} : { surface }),
    rkey,
    cid,
    ...(layout === undefined ? {} : { layout }),
    ...(visibility === undefined ? {} : { visibility }),
    ...(change === undefined ? {} : { unfinished: change }),
  } as OwnedCard;
}

/**
 * The draft with what of `sent` its card now holds taken as opened, so what was put back meanwhile is an edit of it.
 * `confirmed` is the answer naming the draft among the cards it saved.
 */
function adopted(
  draft: Draft,
  card: OwnedCard,
  sent: Exclude<Sent, { readonly delete: true }>,
  confirmed: boolean,
): Draft {
  let next = draft;
  const read = openedDraft(card);
  const content = "content" in sent ? holdsSent(read, sent.content) : undefined;
  // The record was written when it holds what was sent under a new CID.
  const written =
    "text" in sent
      ? read.card.kind === "text" &&
        read.opened === sent.text &&
        read.openedSurface === (sent.surface ?? draft.openedSurface)
      : "content" in sent
        ? content?.holds === true && read.openedSurface === (sent.surface ?? draft.openedSurface)
        : "restyle" in sent && read.openedSurface === sent.surface && heldOf(read.card) === heldOf(draft.card);
  const { pictures } = readAgain(draft, read);
  const opened = { card: read.card, opened: read.opened, openedSurface: read.openedSurface, pictures };
  if (written && card.cid !== draft.cid) {
    next = { ...next, cid: read.cid, ...opened };
    // The next save sends the library image, so it never publishes the draft a second time.
    if (content !== undefined) next = withDraftsPublished(next, content.published);
  } else if (card.cid !== draft.cid && read.card.kind === draft.card.kind && recordPutBack(draft, sent)) {
    // Changed elsewhere, and put back here: an edit of that version, on the CID it opened, so a save still conflicts.
    next = { ...next, ...opened };
  }
  // The page entry was written when the card sits where the save put it, or the answer says so.
  if (sent.layout !== undefined && (confirmed || sameLayout(read.openedLayout, sent.layout))) {
    next = { ...next, openedLayout: sent.layout };
  }
  return next;
}

/**
 * The drafts once a save has answered and the cards reloaded. `local` is the drafts when the answer came, `sent` what
 * the save sent per draft id in request order, `deleted` the rkeys this or an earlier save deleted, `saved` the cards it
 * wrote by index, `pending` the keys of new cards another save not answered yet may have made. Drafts keep their edits,
 * those made since the submit too. A new card is found by its key, so it never becomes a second one. The rules are
 * under "Drafts and saves" in docs/site/profile-editor.md.
 */
export function draftsAfterSave(
  cards: readonly OwnedCard[],
  local: readonly Draft[],
  sent: ReadonlyMap<string, Sent>,
  deleted: ReadonlySet<string>,
  saved: readonly { readonly rkey: string; readonly cid?: string; readonly index: number }[] = [],
  pending: ReadonlySet<string> = new Set(),
): Draft[] {
  const order = [...sent.keys()];
  const byRkey = new Map(cards.map((card) => [card.rkey, card]));
  const places = placesOf(local);
  const resultOf = (draft: Draft) => saved.find(({ index }) => order[index] === draft.id);
  /** The card at the key of the new card `entry` made, once the page or the answer shows it was made as sent. */
  const madeBy = (entry: Sent, answered: string | undefined): OwnedCard | undefined => {
    const card = byRkey.get(answered ?? ("key" in entry ? (entry.key ?? "") : ""));
    return card !== undefined &&
      !deleted.has(card.rkey) &&
      ("text" in entry || "content" in entry) &&
      asCreated(card, entry)
      ? card
      : undefined;
  };
  // A new card deleted while the save made it is on the page now: it stays, marked, for the next save to delete.
  const ids = new Set(local.map((draft) => draft.id));
  const unwanted = [...sent.values()].flatMap((entry): Draft[] => {
    if (entry.rkey !== "" || ids.has(entry.id) || !("text" in entry || "content" in entry)) return [];
    const draft = { ...newDraft(entry.id, "content" in entry ? entry.content.kind : "text"), deleted: true };
    return resultOf(draft) === undefined && madeBy(entry, undefined) === undefined ? [] : [draft];
  });
  const drafts = [...local, ...unwanted].flatMap((draft): Draft[] => {
    const what = sent.get(draft.id);
    if (draft.rkey !== "") {
      if (what !== undefined && "delete" in what && deleted.has(draft.rkey)) {
        // Undone while the delete was out: the card is gone, so it stays as a new card the next save creates again.
        // A card of a kind this version does not know has nothing to make it from.
        if (draft.deleted || cleared(draft)) return [];
        // Its own level is gone with it (card-readers.svelte.ts keeps whom its words were for).
        const remade = { layout: draft.layout, surface: draft.surface };
        if (draft.card.kind === "text")
          return [{ ...newDraft(draft.id), text: draft.text, pictures: draft.pictures, ...remade }];
        if (draft.card.kind === "unknown" || draft.content === null) return [];
        return [{ ...newDraft(draft.id, draft.card.kind), content: draft.content, ...remade }];
      }
      const card = byRkey.get(draft.rkey);
      if (card === undefined) return [draft];
      const follow = (read: OwnedCard): Draft => readAgain(draft, openedDraft(read));
      if (what === undefined || "delete" in what) return [edited(draft) ? draft : follow(card)];
      if (!edited(draft) && !putBack(draft, what)) return [follow(card)];
      const result = resultOf(draft);
      // The answer names a newer version than the read holds: the page could not be read again after the save.
      const unread =
        card.cid === draft.cid && result?.cid !== undefined && result.cid !== "" && result.cid !== card.cid;
      const now = adopted(draft, unread ? cardAsSent(card, what, result.cid) : card, what, result !== undefined);
      // A card with no place of its own was shown where the grid put it, which is where it goes back to.
      return [
        now.layout === null && now.openedLayout !== null ? { ...now, layout: places.get(draft.id) ?? null } : now,
      ];
    }
    if (what === undefined || !("text" in what || "content" in what)) return [draft];
    const result = resultOf(draft);
    const card = madeBy(what, result?.rkey);
    if (card !== undefined) {
      const created = createdDraft(draft, card);
      return [
        "content" in what
          ? withDraftsPublished(created, holdsSent(openedDraft(card), what.content).published)
          : created,
      ];
    }
    // The answer's keys stand even if the reload failed or shows a later change, so a retry updates that card.
    return result?.cid === undefined || result.cid === "" || result.rkey === ""
      ? [draft]
      : [{ ...draft, key: result.rkey, rkey: result.rkey, cid: result.cid }];
  });
  // What is left was made elsewhere. A read from before a delete went through can still hold the card; a deleted rkey
  // never comes back. A card at a new draft's key that is not as this draft made it is left for its next save to meet.
  const held = new Set(drafts.map((draft) => draft.key));
  const others = cards.filter(({ rkey }) => !held.has(rkey) && !pending.has(rkey) && !deleted.has(rkey));
  return [...drafts.filter((draft) => !draft.deleted || draft.rkey !== ""), ...others.map(openedDraft)];
}

/**
 * A new draft once the save created its card: the card's keys and what it holds, as opened, under the draft's edits.
 */
function createdDraft(draft: Draft, card: OwnedCard): Draft {
  const read = openedDraft(card);
  return {
    ...draft,
    key: read.rkey,
    rkey: read.rkey,
    cid: read.cid,
    card: read.card,
    opened: read.opened,
    pictures: readAgain(draft, read).pictures,
    openedLayout: read.openedLayout,
    openedSurface: read.openedSurface,
    visibility: read.visibility,
  };
}
