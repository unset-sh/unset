// The signed-in member's markdown cards, and one commit of the ones they changed. Visibility does not hide them here.
// com.atproto.repo.applyWrites is that commit: each write is a whole record, and a card whose text did not change is
// omitted. The page record is rewritten only when a new card is appended to its list. A missing card is a conflict,
// not a create. The route has already required may(update) on the caller's own profile.
import { documentCommit, type CardWrite } from "@unset-sh/lexicons";
import type { Did } from "../identity/index.ts";
import type { CardRepo } from "./card-repo.ts";
import { ownerCardRefs } from "./public-page.ts";
import { createDocument, saveDocument, type SaveDocumentCode } from "./save-document.ts";
import type { StoreFailure } from "./store.ts";

export type OwnerDocument = { readonly rkey: string; readonly cid: string; readonly text: string };
export type DocumentEdit = { readonly rkey: string; readonly cid: string; readonly text: string };
export type Stopped = "pds_unreachable" | "session_ended" | "scope_missing";

export type OwnedRead =
  | { readonly ok: true; readonly documents: readonly OwnerDocument[] }
  | { readonly ok: false; readonly reason: StoreFailure };

export type OwnedSave = {
  readonly saved: readonly { readonly rkey: string; readonly cid: string; readonly index: number }[];
  readonly conflicts: readonly string[];
  readonly refused: readonly { readonly rkey: string; readonly code: SaveDocumentCode | "not_listed"; readonly index: number }[];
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

type Planned = CardWrite & { readonly index: number };

export async function saveOwnedDocuments(
  repo: CardRepo,
  did: Did,
  edits: readonly DocumentEdit[],
  now: string,
): Promise<OwnedSave> {
  const saved: { rkey: string; cid: string; index: number }[] = [];
  const conflicts: string[] = [];
  const refused: { rkey: string; code: SaveDocumentCode | "not_listed"; index: number }[] = [];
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
  const planned: Planned[] = [];
  for (let index = 0; index < edits.length; index += 1) {
    const edit = edits[index];
    if (edit === undefined) continue;
    if (edit.rkey === "") {
      const created = createDocument(edit.text, now);
      if (!created.ok) {
        refused.push({ rkey: "", code: created.code, index });
        continue;
      }
      planned.push({ op: "create", rkey: repo.allocateRkey(), record: created.record, index });
      continue;
    }
    if (!listed.has(edit.rkey)) {
      refused.push({ rkey: edit.rkey, code: "not_listed", index });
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
      unsaved.push(...planned.map((item) => item.rkey), ...edits.slice(index).map((item) => item.rkey));
      return { saved, conflicts, refused, unsaved, stopped: stop };
    }
    // The editor's CID, compared here: applyWrites in @atproto/api 0.30.3 has no per-record swap on an update.
    if (card.cid !== edit.cid) {
      conflicts.push(edit.rkey);
      continue;
    }
    if (textOf(card.value) === edit.text) continue;
    const next = saveDocument(card.value, edit.text);
    if (!next.ok) {
      refused.push({ rkey: edit.rkey, code: next.code, index });
      continue;
    }
    planned.push({ op: "update", rkey: edit.rkey, record: next.record, index });
  }
  if (planned.length === 0) return { saved, conflicts, refused, unsaved };
  const commit = commitOf(did, page.value, planned, now);
  if (!commit.ok) {
    for (const item of planned) {
      if (item.op === "create") refused.push({ rkey: "", code: "document_invalid", index: item.index });
    }
    const updates = planned.filter((item) => item.op === "update");
    if (updates.length === 0) return { saved, conflicts, refused, unsaved };
    return finish(repo, did, page.value, updates, now, saved, conflicts, refused, unsaved);
  }
  return finish(repo, did, page.value, planned, now, saved, conflicts, refused, unsaved);
}

function commitOf(did: Did, existingPage: unknown, cards: readonly Planned[], now: string) {
  return documentCommit({
    did,
    existingPage: existingPage === null ? null : existingPage,
    cards,
    now,
  });
}

async function finish(
  repo: CardRepo,
  did: Did,
  existingPage: unknown,
  cards: readonly Planned[],
  now: string,
  saved: { rkey: string; cid: string; index: number }[],
  conflicts: string[],
  refused: { rkey: string; code: SaveDocumentCode | "not_listed"; index: number }[],
  unsaved: string[],
): Promise<OwnedSave> {
  const commit = commitOf(did, existingPage, cards, now);
  if (!commit.ok) {
    unsaved.push(...cards.map((item) => item.rkey));
    return { saved, conflicts, refused, unsaved };
  }
  const written = await repo.applyWrites(did, commit.writes);
  if (!written.ok) {
    const keys = cards.map((item) => item.rkey);
    if (written.failure === "conflict") {
      conflicts.push(...keys);
      return { saved, conflicts, refused, unsaved };
    }
    const stop = stoppedOf(written.failure);
    unsaved.push(...keys);
    return { saved, conflicts, refused, unsaved, ...(stop === undefined ? {} : { stopped: stop }) };
  }
  for (let index = 0; index < cards.length; index += 1) {
    const card = cards[index];
    const record = written.records[index];
    if (card === undefined || record === undefined) {
      unsaved.push(card?.rkey ?? "");
      continue;
    }
    saved.push({ rkey: record.rkey, cid: record.cid, index: card.index });
  }
  return { saved, conflicts, refused, unsaved };
}
