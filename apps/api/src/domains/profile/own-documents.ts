// The signed-in member's markdown cards, and one commit of what they changed. Visibility does not hide them here.
// com.atproto.repo.applyWrites is that commit: each write is a whole record or a delete, and a card whose text and
// surface did not change is omitted. The page record is rewritten only when its entries change: a card added or
// deleted, or a named card moved or laid out anew (./page-commit.ts has the order rule). A missing card is a
// conflict, not a create. The route has already required may(update) on the caller's own profile.
//
// The save is a compare-and-swap on the repo commit (@atproto/api 0.32.7 applyWrites `swapCommit`; it has no
// per-record swap): the head is read first, then the page and cards, and the commit is refused if anything was written
// to the repo in between. The editor's CIDs are compared against those reads, so a card changed since the editor
// opened it is a conflict, and the page is rewritten from the copy the swap protects (its visibility included). A delete
// names the CID too, so a card changed since the editor opened it is a conflict and is not deleted; so does a place-only
// entry, which orders or lays out a card without its text.
import { CARD_TYPES, fitsBoard } from "@unset-sh/card-grid";
import { documentCommit, type CardWrite, type CommitRefusal, sameLayout } from "./page-commit.ts";
import type { Did } from "../identity/index.ts";
import type { CardRepo } from "./card-repo.ts";
import { type CardLayout, cardRefs, DOCUMENT_TYPE } from "./public-page.ts";
import { createDocument, saveDocument, type SaveDocumentCode, type Surface, surfaceOf } from "./save-document.ts";
import type { StoreFailure } from "./store.ts";

export type OwnerDocument = {
  readonly rkey: string;
  readonly cid: string;
  readonly text: string;
  readonly layout?: CardLayout;
  readonly surface?: Surface;
};
/**
 * A card to save: its text, its layout on the page (null removes it) and its surface. An absent layout or surface
 * keeps the stored one. An empty rkey and CID create the card.
 */
export type DocumentEdit = {
  readonly rkey: string;
  readonly cid: string;
  readonly text: string;
  readonly layout?: CardLayout | null;
  readonly surface?: Surface;
};
/** A card to delete, with the CID the editor opened. */
export type DocumentDelete = { readonly rkey: string; readonly cid: string; readonly delete: true };
/**
 * A stored card to place without touching its record: it takes its place in the save's order, and `layout` replaces
 * its layout on the page (null removes it, absent keeps it). Its CID must still be the one the editor opened.
 */
export type DocumentPlace = {
  readonly rkey: string;
  readonly cid: string;
  readonly place: true;
  readonly layout?: CardLayout | null;
};
export type DocumentDraft = DocumentEdit | DocumentDelete | DocumentPlace;
export type Stopped = "pds_unreachable" | "session_ended" | "scope_missing";

export type OwnedRead =
  | { readonly ok: true; readonly documents: readonly OwnerDocument[] }
  | { readonly ok: false; readonly reason: StoreFailure };

/** One draft of the save, by its place in the request. A new card's rkey is "" until it is saved. */
export type DraftRef = { readonly rkey: string; readonly index: number };
/** `layout_invalid`: a layout the save changes is off the board or outside a text card's sizes (@unset-sh/card-grid). */
export type RefusalCode = SaveDocumentCode | CommitRefusal | "not_listed" | "layout_invalid";

export type OwnedSave = {
  /** Each edit now stored, with the card's CID, the same one when only the page changed. */
  readonly saved: readonly { readonly rkey: string; readonly cid: string; readonly index: number }[];
  readonly deleted: readonly DraftRef[];
  /** Changed on the PDS since the editor opened it, or a commit that may have landed: reload before saving again. */
  readonly conflicts: readonly DraftRef[];
  readonly refused: readonly (DraftRef & { readonly code: RefusalCode })[];
  /** Not written: saving again is safe. */
  readonly unsaved: readonly DraftRef[];
  readonly stopped?: Stopped;
};

const stoppedOf = (failure: StoreFailure): Stopped | undefined =>
  failure === "pds_unreachable" || failure === "session_ended" || failure === "scope_missing" ? failure : undefined;

export async function readOwnedDocuments(repo: CardRepo, did: Did): Promise<OwnedRead> {
  const page = await repo.loadPage(did);
  if (!page.ok) return { ok: false, reason: page.failure };
  const documents: OwnerDocument[] = [];
  // shortcut: one card at a time, each restoring the session (adapters/atproto/pds/card-repo.ts context()), so a
  // 100-card page opens slowly in the editor; read them together once loadCard shares one operation's session.
  for (const ref of cardRefs(did, page.value)) {
    const card = await repo.loadCard(did, ref.rkey);
    if (!card.ok) {
      if (card.failure === "not_found") continue;
      return { ok: false, reason: card.failure };
    }
    if (card.cid === null) continue;
    const saved = saveDocument(card.value, textOf(card.value));
    if (!saved.ok) continue;
    const text = textOf(card.value);
    if (text.trim() === "") continue;
    const surface = surfaceOf(card.value);
    documents.push({
      rkey: ref.rkey,
      cid: card.cid,
      text,
      ...(ref.layout === undefined ? {} : { layout: ref.layout }),
      ...(surface === undefined ? {} : { surface }),
    });
  }
  return { ok: true, documents };
}

function textOf(value: unknown): string {
  if (typeof value !== "object" || value === null) return "";
  const content = (value as { content?: { text?: unknown } }).content;
  return typeof content?.text === "string" ? content.text : "";
}

/** One draft the commit carries: its card write, if any, and its place on the page unless it is a delete. */
type Step = {
  readonly index: number;
  /** A new card's allocated key. */
  readonly rkey: string;
  readonly kind: "create" | "edit" | "delete";
  /** The CID read for an edit; empty for a create. */
  readonly cid: string;
  readonly write?: CardWrite;
  readonly layout?: CardLayout | null;
};

/** The draft's reference in the answer: a create keeps the empty rkey it was sent with. */
const refOf = (step: Step): DraftRef => ({ rkey: step.kind === "create" ? "" : step.rkey, index: step.index });

function isDocument(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const content = (value as { content?: { $type?: unknown } }).content;
  return content?.$type === DOCUMENT_TYPE;
}

export async function saveOwnedDocuments(
  repo: CardRepo,
  did: Did,
  drafts: readonly DocumentDraft[],
  now: string,
): Promise<OwnedSave> {
  const saved: { rkey: string; cid: string; index: number }[] = [];
  const deleted: DraftRef[] = [];
  const conflicts: DraftRef[] = [];
  const refused: (DraftRef & { code: RefusalCode })[] = [];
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
  // The head first: every read below is at or after it, so swapping on it covers them all.
  const head = await repo.latestCommit(did);
  if (!head.ok) {
    unsaved.push(...all);
    return answer(stoppedOf(head.failure) ?? "pds_unreachable");
  }
  const page = await repo.loadPage(did);
  if (!page.ok) {
    unsaved.push(...all);
    return answer(stoppedOf(page.failure) ?? "pds_unreachable");
  }
  const refs = cardRefs(did, page.value);
  const listed = new Set(refs.map((ref) => ref.rkey));
  const stored = new Map(refs.map((ref) => [ref.rkey, ref.layout]));
  let steps: Step[] = [];
  const named = new Set<string>();
  for (let index = 0; index < drafts.length; index += 1) {
    const draft = drafts[index];
    if (draft === undefined) continue;
    const ref = { rkey: draft.rkey, index };
    // A card is edited, or deleted, once a save; the route refuses a repeat too, and this keeps the commit unambiguous.
    if (draft.rkey !== "") {
      if (named.has(draft.rkey)) {
        refused.push({ ...ref, code: "card_repeated" });
        continue;
      }
      named.add(draft.rkey);
    }
    const placed = "delete" in draft || draft.layout === undefined ? {} : { layout: draft.layout };
    // A layout the save changes must fit the board; one it keeps as stored passes, even below today's limits. A card
    // that is not listed or changed elsewhere is refused for that first.
    const misplaced =
      placed.layout != null &&
      !sameLayout(stored.get(draft.rkey), placed.layout) &&
      !fitsBoard(placed.layout, CARD_TYPES.text);
    if ("text" in draft && draft.rkey === "") {
      if (misplaced) {
        refused.push({ ...ref, code: "layout_invalid" });
        continue;
      }
      const created = createDocument(draft.text, now, draft.surface);
      if (!created.ok) {
        refused.push({ ...ref, code: created.code });
        continue;
      }
      const rkey = repo.allocateRkey();
      steps.push({
        index,
        rkey,
        kind: "create",
        cid: "",
        write: { op: "create", rkey, record: created.record },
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
    if (card.cid !== draft.cid) {
      conflicts.push(ref);
      continue;
    }
    if (misplaced) {
      refused.push({ ...ref, code: "layout_invalid" });
      continue;
    }
    // This route saves markdown cards; another kind is not the editor's to delete or place.
    if (!("text" in draft) && !isDocument(card.value)) {
      refused.push({ ...ref, code: "document_invalid" });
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
    // A stored surface this version does not know is drawn filled, so choosing filled leaves it as it is.
    const surface =
      draft.surface !== undefined && draft.surface !== (surfaceOf(card.value) ?? "filled") ? draft.surface : undefined;
    if (textOf(card.value) === draft.text && surface === undefined) {
      steps.push({ index, rkey: draft.rkey, kind: "edit", cid: draft.cid, ...placed });
      continue;
    }
    const next = saveDocument(card.value, draft.text, surface);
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
      ...placed,
    });
  }
  const commitOf = (list: readonly Step[]) =>
    documentCommit({
      did,
      existingPage: page.value,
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
  const written = await repo.applyWrites(did, commit.writes, head.cid);
  if (!written.ok) {
    const { failure } = written;
    // A refused swap wrote nothing, and an unconfirmed commit may have landed: either way the editor reloads rather
    // than sending the drafts again, which would create the new cards twice.
    if (failure === "conflict" || failure === "unconfirmed") {
      conflicts.push(...steps.map(refOf));
      return answer();
    }
    unsaved.push(...steps.map(refOf));
    return answer(stoppedOf(failure));
  }
  // The card writes come first, in step order, and each create and update answers its record.
  let next = 0;
  for (const step of steps) {
    if (step.write === undefined) saved.push({ rkey: step.rkey, cid: step.cid, index: step.index });
    else if (step.write.op === "delete") deleted.push(refOf(step));
    else {
      const record = written.records[next];
      next += 1;
      if (record === undefined) conflicts.push(refOf(step));
      else saved.push({ rkey: record.rkey, cid: record.cid, index: step.index });
    }
  }
  return answer();
}
