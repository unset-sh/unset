// The signed-in member's markdown cards, and a save of the ones they changed. Visibility does not hide them here.
// Each write swaps on the CID the editor opened. A missing card is a conflict, not a create.
import type { Did } from "../identity/index.ts";
import type { CardRepo } from "./card-repo.ts";
import { ownerCardRefs } from "./public-page.ts";
import { saveDocument, type SaveDocumentCode } from "./save-document.ts";
import type { StoreFailure } from "./store.ts";

export type OwnerDocument = { readonly rkey: string; readonly cid: string; readonly text: string };
export type DocumentEdit = { readonly rkey: string; readonly cid: string; readonly text: string };
export type Stopped = "pds_unreachable" | "session_ended" | "scope_missing";

export type OwnedRead =
  | { readonly ok: true; readonly documents: readonly OwnerDocument[] }
  | { readonly ok: false; readonly reason: StoreFailure };

export type OwnedSave = {
  readonly saved: readonly { readonly rkey: string; readonly cid: string }[];
  readonly conflicts: readonly string[];
  readonly refused: readonly { readonly rkey: string; readonly code: SaveDocumentCode | "not_listed" }[];
  readonly unsaved: readonly string[];
  readonly stopped?: Stopped;
};

const stoppedOf = (failure: StoreFailure): Stopped | undefined =>
  failure === "pds_unreachable" || failure === "session_ended" || failure === "scope_missing" ? failure : undefined;

export async function readOwnedDocuments(repo: CardRepo, did: Did): Promise<OwnedRead> {
  const page = await repo.loadPage(did);
  if (!page.ok) return { ok: false, reason: page.failure };
  const documents: OwnerDocument[] = [];
  for (const ref of ownerCardRefs(did, page.value)) {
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
    documents.push({ rkey: ref.rkey, cid: card.cid, text });
  }
  return { ok: true, documents };
}

function textOf(value: unknown): string {
  if (typeof value !== "object" || value === null) return "";
  const content = (value as { content?: { text?: unknown } }).content;
  return typeof content?.text === "string" ? content.text : "";
}

export async function saveOwnedDocuments(repo: CardRepo, did: Did, edits: readonly DocumentEdit[]): Promise<OwnedSave> {
  const saved: { rkey: string; cid: string }[] = [];
  const conflicts: string[] = [];
  const refused: { rkey: string; code: SaveDocumentCode | "not_listed" }[] = [];
  const unsaved: string[] = [];
  const page = await repo.loadPage(did);
  if (!page.ok) {
    return {
      saved,
      conflicts,
      refused,
      unsaved: edits.map((edit) => edit.rkey),
      stopped: stoppedOf(page.failure) ?? "pds_unreachable",
    };
  }
  const listed = new Set(ownerCardRefs(did, page.value).map((ref) => ref.rkey));
  for (let index = 0; index < edits.length; index += 1) {
    const edit = edits[index];
    if (edit === undefined) continue;
    if (!listed.has(edit.rkey)) {
      refused.push({ rkey: edit.rkey, code: "not_listed" });
      continue;
    }
    const card = await repo.loadCard(did, edit.rkey);
    if (!card.ok) {
      if (card.failure === "not_found") {
        conflicts.push(edit.rkey);
        continue;
      }
      const stop = stoppedOf(card.failure);
      if (stop === undefined) {
        unsaved.push(edit.rkey);
        continue;
      }
      unsaved.push(...edits.slice(index).map((item) => item.rkey));
      return { saved, conflicts, refused, unsaved, stopped: stop };
    }
    if (card.cid !== edit.cid) {
      conflicts.push(edit.rkey);
      continue;
    }
    if (textOf(card.value) === edit.text) continue;
    const next = saveDocument(card.value, edit.text);
    if (!next.ok) {
      refused.push({ rkey: edit.rkey, code: next.code });
      continue;
    }
    const written = await repo.replaceCard(did, edit.rkey, edit.cid, next.record);
    if (!written.ok) {
      if (written.failure === "conflict") {
        conflicts.push(edit.rkey);
        continue;
      }
      const stop = stoppedOf(written.failure);
      unsaved.push(...edits.slice(index).map((item) => item.rkey));
      return { saved, conflicts, refused, unsaved, ...(stop === undefined ? {} : { stopped: stop }) };
    }
    saved.push({ rkey: edit.rkey, cid: written.cid });
  }
  return { saved, conflicts, refused, unsaved };
}
