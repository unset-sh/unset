// The signed-in member's markdown cards, and one commit of the ones they changed. Visibility does not hide them here.
// com.atproto.repo.applyWrites is that commit: each write is a whole record, and a card whose text did not change is
// omitted. The page record is rewritten only when a new card is appended to its list. A missing card is a conflict,
// not a create. The route has already required may(update) on the caller's own profile.
//
// The save is a compare-and-swap on the repo commit (@atproto/api 0.32.7 applyWrites `swapCommit`; it has no
// per-record swap): the head is read first, then the page and cards, and the commit is refused if anything was written
// to the repo in between. The editor's CIDs are compared against those reads, so a card changed since the editor
// opened it is a conflict, and the page is rewritten from the copy the swap protects (its visibility included).
import { documentCommit, type CardWrite, type PageRefusal } from "./page-commit.ts";
import type { Did } from "../identity/index.ts";
import type { CardRepo } from "./card-repo.ts";
import { type CardLayout, cardRefs } from "./public-page.ts";
import { createDocument, saveDocument, type SaveDocumentCode } from "./save-document.ts";
import type { StoreFailure } from "./store.ts";

export type OwnerDocument = {
  readonly rkey: string;
  readonly cid: string;
  readonly text: string;
  readonly layout?: CardLayout;
};
export type DocumentEdit = { readonly rkey: string; readonly cid: string; readonly text: string };
export type Stopped = "pds_unreachable" | "session_ended" | "scope_missing";

export type OwnedRead =
  | { readonly ok: true; readonly documents: readonly OwnerDocument[] }
  | { readonly ok: false; readonly reason: StoreFailure };

/** One draft of the save, by its place in the request. A new card's rkey is "" until it is saved. */
export type DraftRef = { readonly rkey: string; readonly index: number };
export type RefusalCode = SaveDocumentCode | PageRefusal | "not_listed";

export type OwnedSave = {
  readonly saved: readonly { readonly rkey: string; readonly cid: string; readonly index: number }[];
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
    documents.push({
      rkey: ref.rkey,
      cid: card.cid,
      text,
      ...(ref.layout === undefined ? {} : { layout: ref.layout }),
    });
  }
  return { ok: true, documents };
}

function textOf(value: unknown): string {
  if (typeof value !== "object" || value === null) return "";
  const content = (value as { content?: { text?: unknown } }).content;
  return typeof content?.text === "string" ? content.text : "";
}

type Planned = CardWrite & { readonly index: number };

/** The draft's reference in the answer: a create keeps the empty rkey it was sent with. */
const refOf = (item: Planned): DraftRef => ({ rkey: item.op === "create" ? "" : item.rkey, index: item.index });

export async function saveOwnedDocuments(
  repo: CardRepo,
  did: Did,
  edits: readonly DocumentEdit[],
  now: string,
): Promise<OwnedSave> {
  const saved: { rkey: string; cid: string; index: number }[] = [];
  const conflicts: DraftRef[] = [];
  const refused: (DraftRef & { code: RefusalCode })[] = [];
  const unsaved: DraftRef[] = [];
  const all = edits.map((edit, index) => ({ rkey: edit.rkey, index }));
  // The head first: every read below is at or after it, so swapping on it covers them all.
  const head = await repo.latestCommit(did);
  if (!head.ok)
    return { saved, conflicts, refused, unsaved: all, stopped: stoppedOf(head.failure) ?? "pds_unreachable" };
  const page = await repo.loadPage(did);
  if (!page.ok)
    return { saved, conflicts, refused, unsaved: all, stopped: stoppedOf(page.failure) ?? "pds_unreachable" };
  const listed = new Set(cardRefs(did, page.value).map((ref) => ref.rkey));
  let planned: Planned[] = [];
  for (let index = 0; index < edits.length; index += 1) {
    const edit = edits[index];
    if (edit === undefined) continue;
    const ref = { rkey: edit.rkey, index };
    if (edit.rkey === "") {
      const created = createDocument(edit.text, now);
      if (!created.ok) {
        refused.push({ ...ref, code: created.code });
        continue;
      }
      planned.push({ op: "create", rkey: repo.allocateRkey(), record: created.record, index });
      continue;
    }
    if (!listed.has(edit.rkey)) {
      refused.push({ ...ref, code: "not_listed" });
      continue;
    }
    const card = await repo.loadCard(did, edit.rkey);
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
      unsaved.push(...planned.map(refOf), ...all.slice(index));
      return { saved, conflicts, refused, unsaved, stopped: stop };
    }
    if (card.cid !== edit.cid) {
      conflicts.push(ref);
      continue;
    }
    if (textOf(card.value) === edit.text) continue;
    const next = saveDocument(card.value, edit.text);
    if (!next.ok) {
      refused.push({ ...ref, code: next.code });
      continue;
    }
    planned.push({ op: "update", rkey: edit.rkey, record: next.record, index });
  }
  let commit = documentCommit({ did, existingPage: page.value, cards: planned, now });
  if (!commit.ok) {
    // The page cannot list the new cards; the edits to cards already on it still save.
    const code = commit.code;
    for (const item of planned) if (item.op === "create") refused.push({ ...refOf(item), code });
    planned = planned.filter((item) => item.op === "update");
    commit = documentCommit({ did, existingPage: page.value, cards: planned, now });
  }
  if (!commit.ok || planned.length === 0) return { saved, conflicts, refused, unsaved };
  const written = await repo.applyWrites(did, commit.writes, head.cid);
  if (!written.ok) {
    const { failure } = written;
    // A refused swap wrote nothing, and an unconfirmed commit may have landed: either way the editor reloads rather
    // than sending the drafts again, which would create the new cards twice.
    if (failure === "conflict" || failure === "unconfirmed") {
      conflicts.push(...planned.map(refOf));
      return { saved, conflicts, refused, unsaved };
    }
    unsaved.push(...planned.map(refOf));
    const stop = stoppedOf(failure);
    return { saved, conflicts, refused, unsaved, ...(stop === undefined ? {} : { stopped: stop }) };
  }
  planned.forEach((item, index) => {
    const record = written.records[index];
    if (record === undefined) conflicts.push(refOf(item));
    else saved.push({ rkey: record.rkey, cid: record.cid, index: item.index });
  });
  return { saved, conflicts, refused, unsaved };
}
