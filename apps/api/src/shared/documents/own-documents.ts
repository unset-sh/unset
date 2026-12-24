// The member's own cards and the single commit that saves their edits. Visibility does not hide cards here; the
// compare-and-swap and conflict rules are in docs/domains.md.
import { cardVisibility, narrows, readVisibility, type Visibility } from "./visibility.ts";
import { CARD_TYPES, type CardKind, type CardRules, fitsBoard } from "@unset-sh/card-grid";
import { documentCommit, type CardWrite, type CommitRefusal, IMAGE_COLLECTION, sameLayout } from "./page-commit.ts";
import type { Did } from "../identity/index.ts";
import type { CardLoad, CardRepo, ListedRecord, SpaceCardRepo } from "./card-repo.ts";
import { readOwnedStores, type StoreRead } from "./owned-stores.ts";
import {
  heldFor,
  heldLevels,
  heldPage,
  type Hold,
  letGo,
  levelHeld,
  type Narrowing,
  type Narrowings,
  pictureRow,
  WHOLE_PAGE,
} from "./narrowing.ts";
import { CARD_COLLECTION, type CardLayout, cardRefs, PAGE_CARDS, parsedCard } from "./public-page.ts";
import { endLateWrites } from "./repo-head.ts";
import { type CardBody, ownerCardBody, type Surface, type UnknownCard } from "../records/card-kinds.ts";
import { createDocument, saveDocument, type SaveDocumentCode, surfaceOf } from "./save-document.ts";
import { type CardContent, createContent, imageKey, saveContent, type SaveContentCode } from "./save-content.ts";
import { type ImageUse, markdownImages } from "../records/document.ts";
import { withoutInvisible } from "../records/member-text.ts";
import { imageUris, namedImages } from "./card-pictures.ts";
import { type NamedPicture, type NewPicture, type OtherPictures, takeOwnPictures } from "./own-pictures.ts";
import { blobCid } from "@unset-sh/lexicons";
import { acceptedCrop, type Crop, newImageRecord, parseImageRecord } from "../records/image.ts";
import type { ConvertedImage } from "../records/image.ts";
import type { StoreFailure } from "../store-failure.ts";
import { OPEN_SCREEN, type TextScreen } from "../text-safety/screen.ts";

/**
 * Where the editor that changes a stored card's layout may find it: where it opened the card, and where a save of its
 * own with no answer yet may have put it; null for no layout. Anywhere else, someone moved the card meanwhile, which
 * its CID does not show: the layout is the page's. Absent from an editor that does not say.
 */
export type PlacedFrom = readonly (CardLayout | null)[];

/**
 * A card to save: its text, layout (null removes it) and surface. An empty rkey and CID create the card, under `key` (a
 * TID the editor chose) when it names one: sent again, the same card is never made twice. `audience` is who the editor
 * showed the card as being for, on the member's own page (`saveOwnedPages`). `pictures`: the versions the editor had of
 * the pictures the text shows.
 */
export type DocumentEdit = {
  readonly rkey: string;
  readonly cid: string;
  readonly key?: string;
  readonly audience?: Visibility;
  readonly text: string;
  readonly pictures?: readonly Required<NamedPicture>[];
  readonly layout?: CardLayout | null;
  readonly from?: PlacedFrom;
  readonly surface?: Surface;
};
/** A card to delete, with the CID the editor opened. */
export type DocumentDelete = { readonly rkey: string; readonly cid: string; readonly delete: true };
/** A stored card to place without touching its record; `layout` null removes it, absent keeps it. */
export type DocumentPlace = {
  readonly rkey: string;
  readonly cid: string;
  readonly place: true;
  readonly layout?: CardLayout | null;
  readonly from?: PlacedFrom;
};
/** A stored card given another surface, content kept as stored. */
export type DocumentRestyle = {
  readonly rkey: string;
  readonly cid: string;
  readonly restyle: true;
  readonly surface: Surface;
  readonly layout?: CardLayout | null;
  readonly from?: PlacedFrom;
};
/**
 * A stored card's content (any kind but markdown) written over the stored one; an empty rkey and CID create a card, as
 * a DocumentEdit's do.
 */
export type DocumentContent = {
  readonly rkey: string;
  readonly cid: string;
  readonly key?: string;
  readonly audience?: Visibility;
  readonly content: ContentWrite;
  readonly surface?: Surface;
  readonly layout?: CardLayout | null;
  readonly from?: PlacedFrom;
};
/** A draft the member uploaded (POST /me/images), published as a library image in the same commit as its card. */
export type DraftImageUse = { readonly draft: string; readonly alt: string; readonly crop?: Crop };
/** A card's content as a content write sends it: any image use may be a draft instead of a library image. */
export type ContentWrite = CardContent extends infer C
  ? C extends { readonly kind: "pictures" }
    ? Omit<C, "images"> & { readonly images: readonly (ImageUse | DraftImageUse)[] }
    : C extends { readonly kind: "projects"; readonly items: readonly (infer I)[] }
      ? Omit<C, "items"> & {
          readonly items: readonly (Omit<I, "image"> & { readonly image?: ImageUse | DraftImageUse })[];
        }
      : C extends { readonly kind: "article" }
        ? Omit<C, "cover"> & { readonly cover?: ImageUse | DraftImageUse }
        : C
  : never;
/** Where a save finds the member's drafts: undefined when it expired, is not theirs or uploads are off. */
export type DraftPictures = {
  draft(did: Did, id: string): Promise<DraftPicture | undefined | "unavailable">;
};
export type DraftPicture = ConvertedImage & {
  /** Told that a record now holds the draft, once it is written. Never fails, and needs nothing from the drafts' store. */
  readonly saved: () => Promise<void>;
};
const NO_DRAFTS: DraftPictures = { draft: () => Promise.resolve(undefined) };

export type DocumentDraft = DocumentEdit | DocumentDelete | DocumentPlace | DocumentRestyle | DocumentContent;
export type Stopped = "pds_unreachable" | "session_ended" | "scope_missing" | "page_gone";

/** A card as the owner's editor shows it (card-kinds.ts `ownerCardBody`), with its rkey, swap CID and page layout. */
export type OwnerCard = (CardBody | UnknownCard) & {
  readonly rkey: string;
  readonly cid: string;
  readonly layout?: CardLayout;
  /** The card's own level as its page entry names it; absent follows the page (visibility.ts `cardVisibility`). */
  readonly visibility?: Visibility;
};

export type OwnedRead =
  { readonly ok: true; readonly cards: readonly OwnerCard[] } | { readonly ok: false; readonly reason: StoreFailure };

/** One draft of the save, by its place in the request. A new card's rkey is "" until it is saved. */
export type DraftRef = { readonly rkey: string; readonly index: number };
/**
 * `layout_invalid`: a layout off the board or outside its kind's sizes. `surface_invalid`: a surface the kind does not
 * offer. Either also covers a card that breaks the lexicon. `audience_widened`: more people would read what the draft
 * writes than its editor showed.
 */
export type RefusalCode =
  | SaveDocumentCode
  | SaveContentCode
  | CommitRefusal
  | "not_listed"
  | "layout_invalid"
  | "surface_invalid"
  | "image_draft_missing"
  | "image_limit"
  | "content_refused"
  | "audience_widened";
/**
 * A refused draft; a content write names the refused `field` inside its content when there is one (save-content.ts).
 */
export type Refusal = DraftRef & { readonly code: RefusalCode; readonly field?: string };

export type OwnedSave = {
  /** Each edit now stored, with the card's CID, the same one when only the page changed. */
  readonly saved: readonly { readonly rkey: string; readonly cid: string; readonly index: number }[];
  readonly deleted: readonly DraftRef[];
  /** Changed on the PDS since the editor opened it, or a commit that may have landed: reload before saving again. */
  readonly conflicts: readonly DraftRef[];
  readonly refused: readonly Refusal[];
  /** Not written: saving again is safe. */
  readonly unsaved: readonly DraftRef[];
  readonly stopped?: Stopped;
};

const sizes = Object.values(CARD_TYPES);
/** The loosest limits any kind takes, so a card of an unknown kind may be laid out at any size some kind allows. */
const smallest = {
  w: Math.min(...sizes.map((rules) => rules.min.w)),
  h: Math.min(...sizes.map((rules) => rules.min.h)),
};
const UNKNOWN_KIND: CardRules = {
  min: smallest,
  max: { w: Math.max(...sizes.map((rules) => rules.max.w)), h: Math.max(...sizes.map((rules) => rules.max.h)) },
  initial: smallest,
  stretches: false,
  surfaces: [],
};
const rulesOf = (kind: CardKind | "unknown"): CardRules => (kind === "unknown" ? UNKNOWN_KIND : CARD_TYPES[kind]);

const stoppedOf = (failure: StoreFailure): Stopped | undefined =>
  failure === "pds_unreachable" || failure === "session_ended" || failure === "scope_missing" ? failure : undefined;

export async function readOwnedDocuments(repo: CardRepo, did: Did): Promise<OwnedRead> {
  const page = await repo.loadPage(did);
  if (!page.ok) return { ok: false, reason: page.failure };
  if (cardRefs(did, page.value).length === 0) return { ok: true, cards: [] };
  // One listing instead of a read per card: each read restored the session on its own.
  const listed = await repo.listRecords(did, CARD_COLLECTION);
  if (!listed.ok) return { ok: false, reason: listed.failure };
  const records = new Map(listed.records.map((record) => [record.rkey, record]));
  return { ok: true, cards: ownerCards(did, page.value, records) };
}

/** The cards `page` names as the owner's editor shows them, from the store's own `records`. */
function ownerCards(did: Did, page: unknown, records: ReadonlyMap<string, ListedRecord>): readonly OwnerCard[] {
  const cards: OwnerCard[] = [];
  for (const ref of cardRefs(did, page)) {
    const card = records.get(ref.rkey);
    if (card === undefined) continue;
    // A card that breaks the lexicon is left out; an empty, unknown or broken one is listed.
    const record = parsedCard(card.value);
    const body = record === undefined ? undefined : ownerCardBody(record);
    if (body === undefined) continue;
    cards.push({
      ...body,
      rkey: ref.rkey,
      cid: card.cid,
      ...(ref.layout === undefined ? {} : { layout: ref.layout }),
      ...(ref.visibility === undefined ? {} : { visibility: cardVisibility("public", ref.visibility) }),
    });
  }
  return cards;
}

/**
 * Whether the member has no page at all, so their first card may make one: none in the repo, none in their space, where
 * a page they closed leaves its cards, and no change to who sees it still on record.
 */
const hasNoPage = (repoPage: unknown, spacePage: unknown, changes: readonly Narrowing[]): boolean =>
  repoPage === null && spacePage === null && heldFor(changes, WHOLE_PAGE) === undefined;

/** The member's cards in both stores and the changes on record (owned-stores.ts); `noPage` as `hasNoPage` says, `pageGone` when the
 * repo has none all the same. */
export async function readOwnedPages(
  stores: {
    readonly public: CardRepo;
    readonly private: SpaceCardRepo;
    readonly narrowings: Pick<Narrowings, "of">;
  },
  did: Did,
) {
  const read = await readOwnedStores(stores, did, () => stores.narrowings.of(did));
  if (typeof read === "string") return read;
  const shown = (store: StoreRead): OwnedRead =>
    store.ok ? { ok: true, cards: ownerCards(did, store.page, store.records) } : store;
  const { public: open, private: closed, beside: changes } = read;
  const noPage = open.ok && closed.ok && hasNoPage(open.page, closed.page, changes);
  return {
    open: shown(open),
    closed: shown(closed),
    changes,
    noPage,
    pageGone: open.ok && open.page === null && !noPage,
  };
}

function textOf(value: unknown): string {
  if (typeof value !== "object" || value === null) return "";
  const content = (value as { content?: { text?: unknown } }).content;
  return typeof content?.text === "string" ? content.text : "";
}

/** One draft the commit carries: its card write, if any, and its place on the page unless it is a delete. */
type Step = {
  readonly index: number;
  /** A new card's key: the one its draft names, else one allocated here. */
  readonly rkey: string;
  readonly kind: "create" | "edit" | "delete";
  /** The CID read for an edit; empty for a create. */
  readonly cid: string;
  readonly write?: CardWrite;
  readonly layout?: CardLayout | null;
  /** The library images a content write adds, each with the CID its card's strong ref names. */
  readonly images?: readonly NewPicture[];
  /** The picture drafts a content write publishes. */
  readonly drafts?: readonly DraftPicture[];
};

/** The draft's reference in the answer: a create keeps the empty rkey it was sent with. */
const refOf = (step: Step): DraftRef => ({ rkey: step.kind === "create" ? "" : step.rkey, index: step.index });

/** The record key a new card's draft names, or undefined for a stored card and for a draft that leaves it to the store. */
const newKeyOf = (draft: DocumentDraft): string | undefined =>
  draft.rkey === "" && ("text" in draft || "content" in draft) ? draft.key : undefined;

/** The stored card with only `surface` changed, or undefined when the result breaks the lexicon. */
function restyled(stored: unknown, surface: Surface): Readonly<Record<string, unknown>> | undefined {
  if (typeof stored !== "object" || stored === null || Array.isArray(stored)) return undefined;
  const record = { ...stored, surface };
  return parsedCard(record) === undefined ? undefined : record;
}

/** A store's page, and the head read before it: a commit swapped on that head fails if the page changed since. */
export type PageAt = { readonly head: string; readonly page: unknown };

async function pageAt(
  repo: CardRepo,
  did: Did,
): Promise<{ readonly ok: true; readonly at: PageAt } | { readonly ok: false; readonly failure: StoreFailure }> {
  // The head first: every later read is at or after it, so swapping on it covers them all.
  const head = await repo.latestCommit(did);
  if (!head.ok) return head;
  const page = await repo.loadPage(did);
  return page.ok ? { ok: true, at: { head: head.cid, page: page.value } } : page;
}

/** Whether the card's stored layout is neither the one the draft gives it nor one its editor knows of (`PlacedFrom`). */
function movedElsewhere(draft: DocumentDraft, stored: CardLayout | undefined): boolean {
  if ("delete" in draft || draft.layout === undefined || draft.from === undefined) return false;
  return ![draft.layout, ...draft.from].some((place) =>
    place === null ? stored === undefined : sameLayout(stored, place),
  );
}

/**
 * `known`: the page as the caller read it to decide that these drafts belong in `repo`; absent, it is read here.
 * `other`: where a picture of theirs that `repo` lacks may be; absent, only `repo`'s own can be put back on a card.
 */
export async function saveOwnedDocuments(
  repo: CardRepo,
  did: Did,
  drafts: readonly DocumentDraft[],
  now: string,
  pictures: DraftPictures = NO_DRAFTS,
  screen: TextScreen = OPEN_SCREEN,
  known?: PageAt,
  other?: OtherPictures,
): Promise<OwnedSave> {
  const saved: { rkey: string; cid: string; index: number }[] = [];
  const deleted: DraftRef[] = [];
  const conflicts: DraftRef[] = [];
  const refused: Refusal[] = [];
  const unsaved: DraftRef[] = [];
  const answer = (stopped?: Stopped): OwnedSave => ({
    saved,
    deleted,
    conflicts,
    refused,
    unsaved,
    ...(stopped === undefined ? {} : { stopped }),
  });
  const all = drafts.map((draft, index) => ({ rkey: draft.rkey, index }));
  const read = known === undefined ? await pageAt(repo, did) : { ok: true as const, at: known };
  if (!read.ok) {
    unsaved.push(...all);
    return answer(stoppedOf(read.failure) ?? "pds_unreachable");
  }
  const { head, page } = read.at;
  const refs = cardRefs(did, page);
  const listed = new Set(refs.map((ref) => ref.rkey));
  const stored = new Map(refs.map((ref) => [ref.rkey, ref.layout]));
  let steps: Step[] = [];
  const named = new Set<string>();
  for (let index = 0; index < drafts.length; index += 1) {
    const draft = drafts[index];
    if (draft === undefined) continue;
    const ref = { rkey: draft.rkey, index };
    // A card is edited, or deleted, once a save; the route refuses a repeat too, and this keeps the commit unambiguous.
    const newKey = newKeyOf(draft);
    const key = newKey ?? draft.rkey;
    if (key !== "") {
      if (named.has(key)) {
        refused.push({ ...ref, code: "card_repeated" });
        continue;
      }
      named.add(key);
    }
    const placed = "delete" in draft || draft.layout === undefined ? {} : { layout: draft.layout };
    // A layout the save changes must fit the board at its kind's sizes; one it keeps as stored passes, even below
    // today's limits. A card that is not listed or changed elsewhere is refused for that first.
    const misplaced = (kind: CardKind | "unknown" | undefined) =>
      placed.layout != null &&
      !sameLayout(stored.get(draft.rkey), placed.layout) &&
      (kind === undefined || !fitsBoard(placed.layout, rulesOf(kind)));
    if (newKey !== undefined) {
      // A card already there may be this draft's, from a save whose answer was lost, or anyone's: either way it is read
      // before it is changed, never written over.
      const there = await repo.loadCard(did, newKey);
      if (there.ok) {
        conflicts.push(ref);
        continue;
      }
      if (there.failure !== "not_found") {
        const stop = stoppedOf(there.failure);
        if (stop === undefined) {
          unsaved.push(ref);
          continue;
        }
        unsaved.push(...steps.map(refOf), ...all.slice(index));
        return answer(stop);
      }
    }
    if ("text" in draft && draft.rkey === "") {
      if (misplaced("text")) {
        refused.push({ ...ref, code: "layout_invalid" });
        continue;
      }
      const words = await wordPictures(repo, did, draft, undefined, other);
      if (!words.ok) {
        const stop = stoppedOf(words.failure);
        if (stop === undefined) {
          unsaved.push(ref);
          continue;
        }
        unsaved.push(...steps.map(refOf), ...all.slice(index));
        return answer(stop);
      }
      const created = createDocument(draft.text, now, draft.surface, words.uses);
      if (!created.ok) {
        refused.push({ ...ref, code: created.code });
        continue;
      }
      const rkey = newKey ?? repo.allocateRkey();
      steps.push({
        index,
        rkey,
        kind: "create",
        cid: "",
        write: { op: "create", rkey, record: created.record },
        ...(words.images.length === 0 ? {} : { images: words.images }),
        ...placed,
      });
      continue;
    }
    if ("content" in draft && draft.rkey === "") {
      const kind = draft.content.kind;
      if (misplaced(kind)) {
        refused.push({ ...ref, code: "layout_invalid" });
        continue;
      }
      if (draft.surface !== undefined && !rulesOf(kind).surfaces.includes(draft.surface)) {
        refused.push({ ...ref, code: "surface_invalid" });
        continue;
      }
      const published = await publishPictures(repo, pictures, did, draft.content, now, undefined, other);
      if (!published.ok) {
        if ("code" in published) {
          refused.push({ ...ref, code: published.code, field: published.field });
          continue;
        }
        const stop = published.failure === "unavailable" ? undefined : stoppedOf(published.failure);
        if (stop === undefined) {
          unsaved.push(ref);
          continue;
        }
        unsaved.push(...steps.map(refOf), ...all.slice(index));
        return answer(stop);
      }
      const created = createContent(published.content, now, draft.surface, published.added);
      if (!created.ok) {
        refused.push({ ...ref, code: created.code, ...(created.field === undefined ? {} : { field: created.field }) });
        continue;
      }
      const rkey = newKey ?? repo.allocateRkey();
      steps.push({
        index,
        rkey,
        kind: "create",
        cid: "",
        write: { op: "create", rkey, record: created.record },
        ...(published.images.length === 0 ? {} : { images: published.images }),
        drafts: published.drafts,
        ...placed,
      });
      continue;
    }
    if (!listed.has(draft.rkey)) {
      refused.push({ ...ref, code: "not_listed" });
      continue;
    }
    const card = await repo.loadCard(did, draft.rkey);
    if (!card.ok) {
      if (card.failure === "not_found") {
        conflicts.push(ref);
        continue;
      }
      const stop = stoppedOf(card.failure);
      if (stop === undefined) {
        unsaved.push(ref);
        continue;
      }
      unsaved.push(...steps.map(refOf), ...all.slice(index));
      return answer(stop);
    }
    if (card.cid !== draft.cid || movedElsewhere(draft, stored.get(draft.rkey))) {
      conflicts.push(ref);
      continue;
    }
    // An edit saves a text card; any other entry keeps the stored card's kind, which a content write must name.
    const record = parsedCard(card.value);
    const kind = "text" in draft ? "text" : record === undefined ? undefined : ownerCardBody(record).kind;
    if ("content" in draft && kind !== draft.content.kind) {
      refused.push({ ...ref, code: "kind_mismatch" });
      continue;
    }
    if (misplaced(kind)) {
      refused.push({ ...ref, code: "layout_invalid" });
      continue;
    }
    if ("restyle" in draft || ("content" in draft && draft.surface !== undefined)) {
      if (kind === undefined || draft.surface === undefined || !rulesOf(kind).surfaces.includes(draft.surface)) {
        refused.push({ ...ref, code: "surface_invalid" });
        continue;
      }
    }
    if ("restyle" in draft) {
      const next = restyled(card.value, draft.surface);
      if (next === undefined) {
        refused.push({ ...ref, code: "surface_invalid" });
        continue;
      }
      const same = draft.surface === (surfaceOf(card.value) ?? "filled");
      steps.push({
        index,
        rkey: draft.rkey,
        kind: "edit",
        cid: draft.cid,
        ...(same ? {} : { write: { op: "update", rkey: draft.rkey, record: next } }),
        ...placed,
      });
      continue;
    }
    if ("content" in draft) {
      const published = await publishPictures(repo, pictures, did, draft.content, now, card.value, other);
      if (!published.ok) {
        if ("code" in published) {
          refused.push({ ...ref, code: published.code, field: published.field });
          continue;
        }
        const stop = published.failure === "unavailable" ? undefined : stoppedOf(published.failure);
        if (stop === undefined) {
          unsaved.push(ref);
          continue;
        }
        unsaved.push(...steps.map(refOf), ...all.slice(index));
        return answer(stop);
      }
      const next = saveContent(card.value, published.content, published.added);
      if (!next.ok) {
        refused.push({ ...ref, code: next.code, ...(next.field === undefined ? {} : { field: next.field }) });
        continue;
      }
      const surface =
        draft.surface !== undefined && draft.surface !== (surfaceOf(card.value) ?? "filled")
          ? draft.surface
          : undefined;
      const record = surface === undefined ? next.record : restyled(next.record, surface);
      if (record === undefined) {
        refused.push({ ...ref, code: "surface_invalid" });
        continue;
      }
      steps.push({
        index,
        rkey: draft.rkey,
        kind: "edit",
        cid: draft.cid,
        ...(next.changed || surface !== undefined ? { write: { op: "update", rkey: draft.rkey, record } } : {}),
        ...(published.images.length === 0 ? {} : { images: published.images }),
        drafts: published.drafts,
        ...placed,
      });
      continue;
    }
    if ("place" in draft) {
      steps.push({ index, rkey: draft.rkey, kind: "edit", cid: draft.cid, ...placed });
      continue;
    }
    if ("delete" in draft) {
      steps.push({
        index,
        rkey: draft.rkey,
        kind: "delete",
        cid: draft.cid,
        write: { op: "delete", rkey: draft.rkey },
      });
      continue;
    }
    const surface =
      draft.surface !== undefined && draft.surface !== (surfaceOf(card.value) ?? "filled") ? draft.surface : undefined;
    if (textOf(card.value) === draft.text && surface === undefined) {
      steps.push({ index, rkey: draft.rkey, kind: "edit", cid: draft.cid, ...placed });
      continue;
    }
    const words = await wordPictures(repo, did, draft, card.value, other);
    if (!words.ok) {
      const stop = stoppedOf(words.failure);
      if (stop === undefined) {
        unsaved.push(ref);
        continue;
      }
      unsaved.push(...steps.map(refOf), ...all.slice(index));
      return answer(stop);
    }
    const next = saveDocument(card.value, draft.text, surface, words.uses);
    if (!next.ok) {
      refused.push({ ...ref, code: next.code });
      continue;
    }
    steps.push({
      index,
      rkey: draft.rkey,
      kind: "edit",
      cid: draft.cid,
      write: { op: "update", rkey: draft.rkey, record: next.record },
      ...(words.images.length === 0 ? {} : { images: words.images }),
      ...placed,
    });
  }
  // The text checks see each record as it would be written; a refusal gives no field, so it says nothing of why.
  steps = steps.filter((step) => {
    const records = [
      ...(step.write === undefined || step.write.op === "delete"
        ? []
        : [{ ...step.write, collection: CARD_COLLECTION }]),
      ...(step.images ?? []).map((image) => image.write).filter((write) => write.op !== "delete"),
    ];
    if (!records.some((write) => screen.refuses(write))) return true;
    refused.push({ ...refOf(step), code: "content_refused" });
    return false;
  });
  const commitOf = (list: readonly Step[]) =>
    documentCommit({
      did,
      existingPage: page,
      cards: list.flatMap((step) => (step.write === undefined ? [] : [step.write])),
      places: list
        .filter((step) => step.kind !== "delete")
        .map((step) => (step.layout === undefined ? { rkey: step.rkey } : { rkey: step.rkey, layout: step.layout })),
      now,
    });
  let commit = commitOf(steps);
  if (!commit.ok && commit.code !== "card_repeated") {
    // The page cannot list the new cards; the other drafts still save.
    const code = commit.code;
    for (const step of steps) if (step.kind === "create") refused.push({ ...refOf(step), code });
    steps = steps.filter((step) => step.kind !== "create");
    commit = commitOf(steps);
  }
  if (!commit.ok) {
    const code = commit.code;
    refused.push(...steps.map((step) => ({ ...refOf(step), code })));
    return answer();
  }
  if (commit.writes.length === 0) {
    for (const step of steps) saved.push({ rkey: step.rkey, cid: step.cid, index: step.index });
    return answer();
  }
  // New library images go after the cards and the page, so the cards' answers keep their places in `records`.
  // Two cards may take up the same one.
  const images = [
    ...new Map(steps.flatMap((step) => step.images ?? []).map((image) => [image.write.rkey, image])).values(),
  ];
  const writes = [...commit.writes, ...images.map((image) => image.write)];
  const written = await repo.applyWrites(did, writes, head);
  if (!written.ok) {
    const { failure } = written;
    // The PDS answers a create at a taken key as it answers its own faults, so the key itself is read again. It is one
    // commit: a new card that is not there means none of it is. Should it still land, the key keeps the next save from
    // making the card twice.
    const chosen = steps.find((step) => step.kind === "create" && named.has(step.rkey));
    if (failure === "unconfirmed" && chosen !== undefined) {
      const there = await repo.loadCard(did, chosen.rkey);
      if (!there.ok && there.failure === "not_found") {
        unsaved.push(...steps.map(refOf));
        return answer("pds_unreachable");
      }
    }
    // A refused swap wrote nothing, and an unconfirmed commit may have landed: either way the editor reloads rather
    // than sending the drafts again, which would create the new cards twice.
    if (failure === "conflict" || failure === "unconfirmed") {
      conflicts.push(...steps.map(refOf));
      return answer();
    }
    unsaved.push(...steps.map(refOf));
    return answer(stoppedOf(failure));
  }
  await Promise.all(steps.flatMap((step) => step.drafts ?? []).map((draft) => draft.saved()));
  const kept = writes.filter((write) => write.op !== "delete");
  // shortcut: checked in the background after the answer, so a classifier outage never holds a save; a flag lost to a
  // restart is not retried.
  kept.forEach((write, at) => {
    const record = written.records[at];
    if (record !== undefined) void screen.saved(write, record.cid);
  });
  // Each new image's answer must be the CID its card names; a card that names another is reloaded, not reported saved.
  const imageCids = new Map(written.records.slice(written.records.length - images.length).map((r) => [r.rkey, r.cid]));
  const imagesHold = (step: Step) =>
    (step.images ?? []).every((image) => imageCids.get(image.write.rkey) === image.cid);
  // The card writes come first, in step order, and each create and update answers its record.
  let next = 0;
  for (const step of steps) {
    if (step.write === undefined) saved.push({ rkey: step.rkey, cid: step.cid, index: step.index });
    else if (step.write.op === "delete") deleted.push(refOf(step));
    else {
      const record = written.records[next];
      next += 1;
      if (record === undefined || !imagesHold(step)) conflicts.push(refOf(step));
      else saved.push({ rkey: record.rkey, cid: record.cid, index: step.index });
    }
  }
  return answer();
}

/** The draft uses in a content write, each with the field a refusal names. */
function draftUses(content: ContentWrite): readonly { readonly field: string; readonly use: DraftImageUse }[] {
  const isDraft = (use: ImageUse | DraftImageUse | undefined): use is DraftImageUse =>
    use !== undefined && "draft" in use;
  switch (content.kind) {
    case "pictures":
      return content.images.flatMap((use, at) => (isDraft(use) ? [{ field: `images/${at}`, use }] : []));
    case "projects":
      return content.items.flatMap((item, at) =>
        isDraft(item.image) ? [{ field: `items/${at}/image`, use: item.image }] : [],
      );
    case "article":
      return isDraft(content.cover) ? [{ field: "cover", use: content.cover }] : [];
    default:
      return [];
  }
}

/** The content with each draft use replaced by the library image it became. */
function withPublished(content: ContentWrite, published: ReadonlyMap<string, ImageUse["image"]>): CardContent {
  const use = <U extends ImageUse | DraftImageUse>(given: U): ImageUse => {
    if (!("draft" in given)) return given;
    const image = published.get(given.draft);
    if (image === undefined) throw new Error("a draft use was not published");
    return { image, alt: given.alt, ...(given.crop === undefined ? {} : { crop: given.crop }) };
  };
  switch (content.kind) {
    case "pictures":
      return { ...content, images: content.images.map(use) };
    case "projects":
      return {
        ...content,
        items: content.items.map((item) => (item.image === undefined ? item : { ...item, image: use(item.image) })),
      } as CardContent;
    case "article":
      return (content.cover === undefined ? content : { ...content, cover: use(content.cover) }) as CardContent;
    default:
      return content;
  }
}

type Published =
  | {
      readonly ok: true;
      readonly content: CardContent;
      readonly added: ReadonlySet<string>;
      readonly images: readonly NewPicture[];
      readonly drafts: readonly DraftPicture[];
    }
  | {
      readonly ok: false;
      readonly code: "image_draft_missing" | "image_limit" | "content_invalid";
      readonly field: string;
    }
  | { readonly ok: false; readonly failure: StoreFailure | "unavailable" };

/**
 * Each draft the content names, once: its file uploaded to the member's PDS and its library image record built. Nothing
 * is committed here.
 */
async function publishDrafts(
  repo: CardRepo,
  pictures: DraftPictures,
  did: Did,
  content: ContentWrite,
  now: string,
): Promise<Published> {
  const published = new Map<string, ImageUse["image"]>();
  const images: NewPicture[] = [];
  const files = new Map<string, DraftPicture>();
  let stored: Awaited<ReturnType<CardRepo["listRecords"]>> | undefined;
  for (const { field, use } of draftUses(content)) {
    const kept = files.get(use.draft);
    const file = kept ?? (await pictures.draft(did, use.draft));
    if (file === "unavailable") return { ok: false, failure: "unavailable" };
    if (file === undefined) return { ok: false, code: "image_draft_missing", field };
    // A draft's pixel size is known here, so a window that does not hold for it is refused rather than written.
    if (use.crop !== undefined && acceptedCrop(file, use.crop) === undefined) {
      return { ok: false, code: "content_invalid", field: `${field}/crop` };
    }
    if (kept !== undefined) continue;
    files.set(use.draft, file);
    const uploaded = await repo.uploadPicture(did, file.webp);
    if (!uploaded.ok) return "code" in uploaded ? { ok: false, code: uploaded.code, field } : uploaded;
    // A picture chosen from the member's pictures is the same file: the store's record of it is used, not a second
    // one, and a private picture a public card uses gets its one copy in the repo here.
    stored ??= await repo.listRecords(did, IMAGE_COLLECTION);
    if (!stored.ok) return { ok: false, failure: stored.failure };
    const same = stored.records.find((image) => {
      const parsed = parseImageRecord(image.value);
      return parsed.ok && blobCid(parsed.record.image) === uploaded.file.ref.$link;
    });
    if (same !== undefined) {
      published.set(use.draft, { uri: `at://${did}/${IMAGE_COLLECTION}/${same.rkey}`, cid: same.cid });
      continue;
    }
    const record = newImageRecord(uploaded.file, file, now);
    if (record === undefined) return { ok: false, code: "content_invalid", field };
    const rkey = repo.allocateRkey();
    const cid = await repo.recordCid(record);
    published.set(use.draft, { uri: `at://${did}/${IMAGE_COLLECTION}/${rkey}`, cid });
    images.push({ write: { op: "create", collection: IMAGE_COLLECTION, rkey, record }, cid });
  }
  return {
    ok: true,
    content: withPublished(content, published),
    added: new Set([...published.values()].map((image) => imageKey({ image, alt: "" }))),
    images,
    drafts: [...files.values()],
  };
}

/** `publishDrafts`, and the pictures of the member's own that the content names and the `stored` card does not. */
async function publishPictures(
  repo: CardRepo,
  pictures: DraftPictures,
  did: Did,
  content: ContentWrite,
  now: string,
  stored: unknown,
  other: OtherPictures | undefined,
): Promise<Published> {
  const published = await publishDrafts(repo, pictures, did, content, now);
  if (!published.ok) return published;
  const listed = new Set(namedImages(stored).map((image) => imageKey({ image, alt: "" })));
  const named = namedImages(content).filter((image) => !listed.has(imageKey({ image, alt: "" })));
  const own = await takeOwnPictures(repo, did, named, other);
  if (!own.ok) return own;
  return {
    ...published,
    added: new Set([...published.added, ...own.refs.map((image) => imageKey({ image, alt: "" }))]),
    images: [...published.images, ...own.images],
  };
}

/** The pictures of the member's own that a draft's text shows and the `stored` card does not list, described as it does. */
async function wordPictures(
  repo: CardRepo,
  did: Did,
  { text, pictures = [] }: Pick<DocumentEdit, "text" | "pictures">,
  stored: unknown,
  other: OtherPictures | undefined,
): Promise<
  | { readonly ok: true; readonly uses: readonly ImageUse[]; readonly images: readonly NewPicture[] }
  | { readonly ok: false; readonly failure: StoreFailure }
> {
  const listed = imageUris(stored);
  const shown = markdownImages(withoutInvisible(text)).filter(({ src }) => !listed.has(src));
  const versions = new Map(pictures.map(({ uri, cid }) => [uri, cid]));
  const own = await takeOwnPictures(
    repo,
    did,
    shown.map(({ src }): NamedPicture => {
      const cid = versions.get(src);
      return cid === undefined ? { uri: src } : { uri: src, cid };
    }),
    other,
  );
  if (!own.ok) return own;
  const uses = own.refs.map((image) => ({ image, alt: shown.find(({ src }) => src === image.uri)?.alt ?? "" }));
  return { ok: true, uses, images: own.images };
}

/** The member's two stores, and what keeps a card for fewer people from being written to the public one. */
export type OwnedStores = {
  readonly public: CardRepo;
  readonly private: CardRepo;
  /** The member's changes to fewer people (narrowing.ts); throws when they cannot be read. */
  readonly narrowings: Narrowings;
  /** Moves a card that is not public but still in the repo to the space; `cid` is the version the editor opened. */
  readonly moveInside: (
    did: Did,
    rkey: string,
    cid: string,
  ) => Promise<
    | { readonly ok: true; readonly cid: string }
    | { readonly ok: false; readonly stopped: Stopped }
    | { readonly ok: false; readonly conflict: true }
  >;
  /** A picture's file from either store; undefined when it cannot be read. */
  readonly readPicture: (
    store: "public" | "private",
    did: Did,
    rkey: string,
    cid: string,
  ) => Promise<Uint8Array | undefined>;
};

/** The cards a save deletes, each held to its owner until it is known what became of it. */
export type DeleteHolds = Map<string, Hold>;

/**
 * Holds each card `drafts` delete to its owner, before anything is asked of the PDS. Unless the save then finds that the
 * card changed meanwhile, it stays held: until it is seen gone, or the member deletes it again or chooses who sees it.
 * Undefined, with nothing recorded, when more would be kept for cards that may never have been than the member can have
 * cards, and not each of the new ones is seen in a store.
 */
export async function holdDeletes(
  { narrowings, ...stores }: Pick<OwnedStores, "public" | "private" | "narrowings">,
  did: Did,
  drafts: readonly DocumentDraft[],
): Promise<DeleteHolds | undefined> {
  const held: DeleteHolds = new Map();
  const going = drafts.filter((draft) => "delete" in draft && draft.rkey !== "");
  const known = going.length === 0 ? [] : await narrowings.of(did);
  const rowOf = new Map(known.map((each) => [each.card, each]));
  const kept = known.filter((each) => each.unsent === true).length;
  const added = [...new Set(going.map(({ rkey }) => rkey))].filter((rkey) => !rowOf.has(rkey));
  if (kept + added.length > MAX_UNSENT) {
    // Rows kept for cards that never were must not keep the member from deleting one that is there.
    for (const rkey of added) {
      const found = (await stores.public.loadCard(did, rkey)).ok || (await stores.private.loadCard(did, rkey)).ok;
      if (!found) return undefined;
    }
  }
  for (const { rkey, cid } of going) {
    const before = rowOf.get(rkey);
    const ask = {
      card: rkey,
      level: "only-me",
      ownLevel: null,
      withPage: false,
      sourceCid: cid,
      deletes: true,
      // Over an earlier change a server may have been asked already.
      ...(before === undefined || before.unsent === true ? { unsent: true as const } : {}),
    } as const;
    held.set(rkey, { row: await narrowings.begin(did, ask), before });
  }
  return held;
}

/**
 * How many deletions no server was asked for are kept, finished or not: a page lists at most 100 cards, and the member
 * has one in each store. More can only be for cards that never were.
 */
const MAX_UNSENT = 2 * PAGE_CARDS;
/** How many cards are looked for at once. */
const LOOKS = 10;

/**
 * Leaves each deletion in `left` that no server was asked for to the page job's last look, once both stores say that there
 * is no such card. Its row stays: the card may have been there, and the index may hear of it only now.
 */
async function settleMissing(stores: OwnedStores, did: Did, left: readonly Hold[]): Promise<void> {
  const unsent = left.filter(({ row }) => row.unsent === true);
  const missing = async ({ row }: Hold) => {
    const there = await Promise.all([stores.public.loadCard(did, row.card), stores.private.loadCard(did, row.card)]);
    return there.every((card) => !card.ok && card.failure === "not_found");
  };
  for (let from = 0; from < unsent.length; from += LOOKS) {
    const some = unsent.slice(from, from + LOOKS);
    const gone = await Promise.all(some.map(missing));
    for (const [at, { row }] of some.entries())
      if (gone[at] === true) await stores.narrowings.update(did, row, { state: "settling" });
    // A server that does not answer is not asked for the rest; the page job is.
    if (gone.includes(false)) return;
  }
}

/** Failures of a commit that another try may not have: the PDS is away, the sign-in ended, or no answer came. */
export const mayPass = (failure: string): boolean =>
  failure === "pds_unreachable" || failure === "session_ended" || failure === "unconfirmed";

/**
 * A store that says what its commit made of the cards in `held`. One that landed leaves the row to be ended by the page
 * job once the repo is seen without the card (`settling`): the index others read may hear of it much later. One refused
 * because the page changed puts things back. Any other refusal is the member's to answer, and what another try may
 * finish stays with the job (`finishDelete`).
 */
const tellingDeletes = (repo: CardRepo, narrowings: Narrowings, held: DeleteHolds): CardRepo => ({
  ...repo,
  async applyWrites(did, writes, swap) {
    const going = writes.flatMap((write) => {
      const hold = write.op === "delete" && write.collection === CARD_COLLECTION ? held.get(write.rkey) : undefined;
      return hold === undefined ? [] : [hold];
    });
    const asked: Hold[] = [];
    let replaced = false;
    for (const { row, before } of going) {
      // From here on the card can be gone because of this, whatever is answered.
      const now = row.unsent === true ? await narrowings.update(did, row, { unsent: undefined }) : row;
      replaced ||= now === null;
      asked.push({ row: now ?? row, before });
    }
    // Something else is asked of one of the cards by now, so nothing says that a server was asked to delete it.
    const written = replaced
      ? { ok: false as const, failure: "conflict" as const }
      : await repo.applyWrites(did, writes, swap);
    for (const hold of asked) {
      const { row, before } = hold;
      held.delete(row.card);
      if (written.ok) {
        // A public copy that a move left behind goes next (`dropLeftCopy`), by the version that move started from.
        const left = before?.state === "moving" && before.deletes !== true;
        await narrowings.update(did, row, left ? { sourceCid: before.sourceCid } : { state: "settling" });
      } else if (written.failure === "conflict") await letGo(narrowings, did, hold);
      else if (!mayPass(written.failure)) await narrowings.update(did, row, { state: "conflict" });
    }
    return written;
  },
});

/** Whether the draft writes the card's own record, not only its place on the page. */
const writesCard = (draft: DocumentDraft): boolean => !("delete" in draft) && !("place" in draft);

/** Whether the draft carries words or pictures of the member's, not only a place, a surface or a delete. */
const writesContent = (draft: DocumentDraft): draft is DocumentEdit | DocumentContent =>
  "text" in draft || "content" in draft;

/**
 * One save across the member's two stores: a personal-space card is saved there, every other in their repo, each in its
 * own commit. What the member writes for fewer people is never sent to the repo: a card whose level is not public, but
 * which has not been moved yet, is moved first, and stays unsaved when it cannot be. Words written for fewer people than
 * would read them now are not saved at all (`audience_widened`): the member is asked first.
 *
 * A missing page says nothing of who may read a card. Only a save that names itself the member's first page
 * (`firstPage`: their editor found that they have none) makes one around its cards. Any other that finds no page is a
 * conflict but for what it deletes, and so is a new card for a first page that is there by now.
 *
 * A new card whose key is that of one deleted here is a conflict too: it is a save sent again, not a new card.
 */
export async function saveOwnedPages(
  stores: OwnedStores,
  did: Did,
  drafts: readonly DocumentDraft[],
  now: string,
  pictures: DraftPictures = NO_DRAFTS,
  screens: { readonly public: TextScreen; readonly private: TextScreen } = {
    public: OPEN_SCREEN,
    private: OPEN_SCREEN,
  },
  deletes?: DeleteHolds,
  firstPage = false,
): Promise<OwnedSave> {
  const nothingSaved = (failure: StoreFailure | "page_gone"): OwnedSave => {
    const stopped = failure === "page_gone" ? failure : stoppedOf(failure);
    return {
      saved: [],
      deleted: [],
      conflicts: [],
      refused: [],
      unsaved: drafts.map((draft, index) => ({ rkey: draft.rkey, index })),
      ...(stopped === undefined ? {} : { stopped }),
    };
  };
  const held = deletes ?? (await holdDeletes(stores, did, drafts));
  if (held === undefined) return nothingSaved("pds_unreachable");
  if (held.size > 0) {
    // Nobody is told that a card is deleted while an earlier commit may still bring it back. It stays held till then.
    const ended = await endLateWrites(stores.public, stores.narrowings, did);
    if (!ended.ok)
      return nothingSaved(
        ended.reason === "failed" || ended.reason === "unconfirmed" ? "pds_unreachable" : ended.reason,
      );
  }
  /** The space's page now and its cards; a grant without the space permission has no space, so nothing of it to save. */
  const readSpace = async () => {
    const read = await pageAt(stores.private, did);
    if (read.ok) return { ok: true as const, at: read.at, refs: cardRefs(did, read.at.page) };
    return read.failure === "scope_missing" ? { ok: true as const, at: undefined, refs: [] } : read;
  };
  const first = await readSpace();
  if (!first.ok) return nothingSaved(first.failure);
  let space = first;
  let inSpace = new Set(space.refs.map((ref) => ref.rkey));
  /** The repo's page now, the level it gives a new card, and the listed cards that are not public. */
  const readRepo = async () => {
    const read = await pageAt(stores.public, did);
    if (!read.ok) return read;
    const recorded = await stores.narrowings.of(did);
    const level = readVisibility(heldPage(did, read.at.page, recorded));
    const changing = heldLevels(recorded);
    const refs = cardRefs(did, read.at.page);
    const levels = new Map([...refs, ...space.refs].map((ref) => [ref.rkey, levelHeld(level, ref, changing)]));
    const closed = refs.filter((ref) => levelHeld(level, ref, changing) !== "public");
    return {
      ok: true as const,
      at: read.at,
      level,
      levels,
      closed: new Set(closed.map((ref) => ref.rkey)),
      /** Keys of cards the member deleted here: their rows stay once the deletion is done. */
      deleted: new Set(recorded.filter((change) => change.deletes === true).map((change) => change.card)),
      none: space.at !== undefined && hasNoPage(read.at.page, space.at.page, recorded),
    };
  };
  // Not read when the save only deletes private cards. Without it nothing says that there is a page, nor who may see a
  // card, so nothing is saved.
  let repo = drafts.some((draft) => !inSpace.has(draft.rkey) || !("delete" in draft)) ? await readRepo() : undefined;
  if (repo?.ok === false) return nothingSaved(repo.failure);
  const conflicts: DraftRef[] = [];
  const refused: Refusal[] = [];
  const unsaved: DraftRef[] = [];
  /** Why drafts are left unsaved before either store's commit. */
  let halted: Stopped | undefined;
  const ready: { readonly draft: DocumentDraft; readonly index: number }[] = [];
  /** Whether the page the draft was made for is not the one that is there. */
  const pageGone = (draft: DocumentDraft) => {
    if (repo?.ok !== true || "delete" in draft) return false;
    return repo.at.page === null ? !(firstPage && repo.none) : firstPage && draft.rkey === "";
  };
  const misplaced = (draft: DocumentDraft) =>
    writesCard(draft) && !inSpace.has(draft.rkey) && repo?.ok === true && repo.closed.has(draft.rkey);
  /**
   * Whether more people would read what the draft writes than its editor showed. An editor that does not say showed it to
   * the member alone, as far as this can tell.
   */
  const widened = (draft: DocumentDraft) =>
    writesContent(draft) &&
    repo?.ok === true &&
    narrows(repo.levels.get(draft.rkey) ?? repo.level, draft.audience ?? "only-me");
  /**
   * The card at a new card's key in the store that one would not go to: the page's level, or the card's own, may have
   * changed since it was made, and a page may have lost it. The commit looks in the store it does go to.
   */
  const inOtherStore = async (key: string): Promise<CardLoad> => {
    if (repo?.ok === true && repo.level !== "public") return stores.public.loadCard(did, key);
    // This sign-in cannot reach the space, so no save of it made a card there.
    return space.at === undefined ? { ok: false, failure: "not_found" } : stores.private.loadCard(did, key);
  };
  const onPage = new Set(repo?.ok === true ? cardRefs(did, repo.at.page).map((ref) => ref.rkey) : []);
  let moves = 0;
  for (const [index, draft] of drafts.entries()) {
    const newKey = newKeyOf(draft);
    const taken =
      newKey !== undefined &&
      (inSpace.has(newKey) || onPage.has(newKey) || (repo?.ok === true && repo.deleted.has(newKey)));
    if (pageGone(draft) || taken) {
      conflicts.push({ rkey: draft.rkey, index });
      continue;
    }
    if (widened(draft)) {
      refused.push({ rkey: draft.rkey, index, code: "audience_widened" });
      continue;
    }
    if (newKey !== undefined) {
      const there = await inOtherStore(newKey);
      if (there.ok) {
        conflicts.push({ rkey: draft.rkey, index });
        continue;
      }
      if (there.failure !== "not_found") {
        unsaved.push({ rkey: draft.rkey, index });
        halted = stoppedOf(there.failure);
        continue;
      }
    }
    if (!misplaced(draft)) {
      ready.push({ draft, index });
      continue;
    }
    moves += 1;
    const moved = await stores.moveInside(did, draft.rkey, draft.cid);
    if (moved.ok) {
      inSpace.add(draft.rkey);
      ready.push({ draft: { ...draft, cid: moved.cid }, index });
    } else if ("conflict" in moved) conflicts.push({ rkey: draft.rkey, index });
    else {
      unsaved.push({ rkey: draft.rkey, index });
      halted = moved.stopped;
    }
  }
  // A move commits to both stores, so every draft is judged again, by the two pages as they are after it.
  if (moves > 0 && ready.length > 0) {
    const moved = await readSpace();
    if (moved.ok) {
      space = moved;
      inSpace = new Set(space.refs.map((ref) => ref.rkey));
    }
    repo = await readRepo();
    const unread = moved.ok ? (repo.ok ? undefined : repo.failure) : moved.failure;
    for (const { draft, index } of ready.splice(0)) {
      const ref = { rkey: draft.rkey, index };
      if (unread !== undefined) {
        unsaved.push(ref);
        halted = stoppedOf(unread) ?? "pds_unreachable";
      } else if (pageGone(draft) || misplaced(draft) || widened(draft)) conflicts.push(ref);
      else ready.push({ draft, index });
    }
  }
  const isPrivate = (draft: DocumentDraft) =>
    draft.rkey === "" ? repo?.ok === true && repo.level !== "public" : inSpace.has(draft.rkey);
  const parts = [false, true].map((own) => {
    const mine = ready.filter(({ draft }) => isPrivate(draft) === own);
    return { at: mine.map(({ index }) => index), drafts: mine.map(({ draft }) => draft) };
  });
  const [open, closed] = parts as [(typeof parts)[number], (typeof parts)[number]];
  const picturesIn = (store: "public" | "private"): OtherPictures => ({
    listRecords: (...asked) => stores[store].listRecords(...asked),
    read: (...asked) => stores.readPicture(store, ...asked),
    deleting: async (member, file) => heldFor(await stores.narrowings.of(member), pictureRow(file)) !== undefined,
  });
  const none: OwnedSave = { saved: [], deleted: [], conflicts: [], refused: [], unsaved: [] };
  const answers = [
    open.drafts.length === 0
      ? none
      : await saveOwnedDocuments(
          tellingDeletes(stores.public, stores.narrowings, held),
          did,
          open.drafts,
          now,
          pictures,
          screens.public,
          repo?.ok === true ? repo.at : undefined,
          picturesIn("private"),
        ),
    closed.drafts.length === 0
      ? none
      : await saveOwnedDocuments(
          tellingDeletes(stores.private, stores.narrowings, held),
          did,
          closed.drafts,
          now,
          pictures,
          screens.private,
          space.at,
          picturesIn("public"),
        ),
  ];
  // Not sent, as the card is not the one the member opened.
  for (const { rkey } of answers.flatMap((answer) => answer.conflicts)) {
    const hold = held.get(rkey);
    if (hold !== undefined) await letGo(stores.narrowings, did, hold);
  }
  /** Cards an earlier deletion took away by now, though this save, made before that, asks for it again. */
  const gone = new Set<string>();
  for (const { rkey } of answers.flatMap((answer) => [...answer.conflicts, ...answer.refused])) {
    const hold = held.get(rkey);
    if (hold?.before?.deletes !== true || hold.before.state !== "finished") continue;
    const there = await Promise.all([stores.public.loadCard(did, rkey), stores.private.loadCard(did, rkey)]);
    if (!there.every((card) => !card.ok && card.failure === "not_found")) continue;
    gone.add(rkey);
    await letGo(stores.narrowings, did, hold);
  }
  await settleMissing(stores, did, [...held.values()]);
  const back = <T extends { readonly index: number }>(part: 0 | 1, items: readonly T[]) =>
    items.map((item) => ({ ...item, index: (part === 0 ? open : closed).at[item.index] as number }));
  const changed = answers.flatMap((answer, part) => back(part as 0 | 1, answer.conflicts));
  const turnedDown = answers.flatMap((answer, part) => back(part as 0 | 1, answer.refused));
  const stopped = answers[0]?.stopped ?? answers[1]?.stopped ?? halted;
  return {
    saved: answers.flatMap((answer, part) => back(part as 0 | 1, answer.saved)),
    deleted: [
      ...answers.flatMap((answer, part) => back(part as 0 | 1, answer.deleted)),
      ...[...changed, ...turnedDown].flatMap(({ rkey, index }) => (gone.has(rkey) ? [{ rkey, index }] : [])),
    ],
    conflicts: [...conflicts, ...changed.filter(({ rkey }) => !gone.has(rkey))],
    refused: [...refused, ...turnedDown.filter(({ rkey }) => !gone.has(rkey))],
    unsaved: [...unsaved, ...answers.flatMap((answer, part) => back(part as 0 | 1, answer.unsaved))],
    ...(stopped === undefined ? {} : { stopped }),
  };
}

/** The owner's public and private cards merged into the board's reading order (top row first, then left to right). */
export function inReadingOrder(open: readonly OwnerCard[], closed: readonly OwnerCard[]): OwnerCard[] {
  const at = (card: OwnerCard) =>
    card.layout === undefined ? Number.POSITIVE_INFINITY : card.layout.y * 1000 + card.layout.x;
  const merged: OwnerCard[] = [];
  let i = 0;
  let j = 0;
  while (i < open.length || j < closed.length) {
    const a = open[i];
    const b = closed[j];
    if (b === undefined || (a !== undefined && at(a) <= at(b))) {
      merged.push(a as OwnerCard);
      i += 1;
    } else {
      merged.push(b);
      j += 1;
    }
  }
  return merged;
}
