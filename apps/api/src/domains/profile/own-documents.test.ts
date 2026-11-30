import { describe, expect, test } from "bun:test";
import type { DocumentWrite } from "@unset-sh/lexicons";
import type { Did } from "../identity/index.ts";
import type { CardRepo } from "./card-repo.ts";
import { saveOwnedDocuments } from "./own-documents.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
const NEXT = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqj";
const NOTE = `at://${DID}/sh.unset.card/3jzfcijpj2z2a`;
const NOW = "2026-11-28T12:00:00.000Z";
const NEW = "3jzfcijpj2z2c";

const page = {
  $type: "sh.unset.actor.page",
  cards: [{ uri: NOTE }],
  visibility: "signed-in",
  createdAt: "2026-10-01T00:00:00.000Z",
  note: "kept",
};
const card = {
  $type: "sh.unset.card",
  content: { $type: "sh.unset.md.defs#document", text: "Shore" },
  createdAt: "2026-11-25T15:00:00.000Z",
};

function repo(overrides: Partial<CardRepo> = {}): CardRepo {
  return {
    loadPage: async () => ({ ok: true, value: page }),
    loadCard: async () => ({ ok: true, value: card, cid: CID }),
    allocateRkey: () => NEW,
    applyWrites: async () => ({ ok: true, records: [{ rkey: NEW, cid: NEXT }] }),
    ...overrides,
  };
}

describe("saveOwnedDocuments", () => {
  test("an unlisted card is refused and a stale CID conflicts, with no write", async () => {
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      repo({
        applyWrites: async (_did, batch) => {
          writes.push([...batch]);
          return { ok: true, records: [] };
        },
        loadCard: async (_did, rkey) =>
          rkey === "3jzfcijpj2z2a" ? { ok: true, value: card, cid: "bafyrei-other" } : { ok: false, failure: "not_found" },
      }),
      DID,
      [
        { rkey: "3jzfcijpj2z2a", cid: CID, text: "Later" },
        { rkey: "not-on-the-page", cid: CID, text: "No" },
      ],
      NOW,
    );
    expect(writes).toEqual([]);
    expect(result.conflicts).toEqual(["3jzfcijpj2z2a"]);
    expect(result.refused).toEqual([{ rkey: "not-on-the-page", code: "not_listed", index: 1 }]);
  });

  test("a missing card is a conflict and is not created", async () => {
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      repo({
        loadCard: async () => ({ ok: false, failure: "not_found" }),
        applyWrites: async (_did, batch) => {
          writes.push([...batch]);
          return { ok: true, records: [] };
        },
      }),
      DID,
      [{ rkey: "3jzfcijpj2z2a", cid: CID, text: "Later" }],
      NOW,
    );
    expect(writes).toEqual([]);
    expect(result.conflicts).toEqual(["3jzfcijpj2z2a"]);
    expect(result.saved).toEqual([]);
  });

  test("a text change updates that card and does not rewrite the page", async () => {
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      repo({
        applyWrites: async (_did, batch) => {
          writes.push([...batch]);
          return { ok: true, records: batch.map((write) => ({ rkey: write.rkey, cid: NEXT })) };
        },
      }),
      DID,
      [{ rkey: "3jzfcijpj2z2a", cid: CID, text: "Later" }],
      NOW,
    );
    expect(writes).toHaveLength(1);
    expect(writes[0]?.map((write) => write.collection)).toEqual(["sh.unset.card"]);
    expect(writes[0]?.[0]).toMatchObject({ op: "update", rkey: "3jzfcijpj2z2a" });
    expect(writes[0]?.[0]?.record).toMatchObject({ content: { text: "Later" }, createdAt: card.createdAt });
    expect(result.saved).toEqual([{ rkey: "3jzfcijpj2z2a", cid: NEXT, index: 0 }]);
  });

  test("a new card and the page that lists it are one commit", async () => {
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      repo({
        applyWrites: async (_did, batch) => {
          writes.push([...batch]);
          return { ok: true, records: batch.map((write) => ({ rkey: write.rkey, cid: NEXT })) };
        },
      }),
      DID,
      [{ rkey: "", cid: "", text: "A new shore" }],
      NOW,
    );
    expect(writes).toHaveLength(1);
    expect(writes[0]?.map((write) => ({ op: write.op, collection: write.collection, rkey: write.rkey }))).toEqual([
      { op: "create", collection: "sh.unset.card", rkey: NEW },
      { op: "update", collection: "sh.unset.actor.page", rkey: "self" },
    ]);
    expect(writes[0]?.[0]?.record).not.toHaveProperty("width");
    expect(writes[0]?.[0]?.record).not.toHaveProperty("surface");
    expect(writes[0]?.[1]?.record).toMatchObject({
      visibility: "signed-in",
      createdAt: "2026-10-01T00:00:00.000Z",
      note: "kept",
      cards: [{ uri: NOTE }, { uri: `at://${DID}/sh.unset.card/${NEW}` }],
    });
    expect(result.saved).toEqual([{ rkey: NEW, cid: NEXT, index: 0 }]);
  });

  test("empty text is refused and writes nothing", async () => {
    const writes: string[] = [];
    const result = await saveOwnedDocuments(
      repo({
        applyWrites: async () => {
          writes.push("called");
          return { ok: true, records: [] };
        },
      }),
      DID,
      [{ rkey: "", cid: "", text: "  " }],
      NOW,
    );
    expect(writes).toEqual([]);
    expect(result.refused).toEqual([{ rkey: "", code: "document_empty", index: 0 }]);
    expect(result.saved).toEqual([]);
  });

  test("a PDS outage leaves that card and every later card unsaved", async () => {
    const result = await saveOwnedDocuments(
      repo({ loadPage: async () => ({ ok: false, failure: "pds_unreachable" }) }),
      DID,
      [
        { rkey: "3jzfcijpj2z2a", cid: CID, text: "Later" },
        { rkey: "3jzfcijpj2z2b", cid: CID, text: "After" },
      ],
      NOW,
    );
    expect(result.unsaved).toEqual(["3jzfcijpj2z2a", "3jzfcijpj2z2b"]);
    expect(result.stopped).toBe("pds_unreachable");
    expect(result.saved).toEqual([]);
  });

  test("session_ended stops the rest and does not commit", async () => {
    const writes: string[] = [];
    const result = await saveOwnedDocuments(
      repo({
        loadPage: async () => ({
          ok: true,
          value: { ...page, cards: [{ uri: NOTE }, { uri: `at://${DID}/sh.unset.card/3jzfcijpj2z2b` }] },
        }),
        loadCard: async (_did, rkey) =>
          rkey === "3jzfcijpj2z2a" ? { ok: true, value: card, cid: CID } : { ok: false, failure: "session_ended" },
        applyWrites: async () => {
          writes.push("called");
          return { ok: true, records: [] };
        },
      }),
      DID,
      [
        { rkey: "3jzfcijpj2z2a", cid: CID, text: "Later" },
        { rkey: "3jzfcijpj2z2b", cid: CID, text: "After" },
      ],
      NOW,
    );
    expect(writes).toEqual([]);
    expect(result.saved).toEqual([]);
    expect(result.unsaved).toEqual(["3jzfcijpj2z2a", "3jzfcijpj2z2b"]);
    expect(result.stopped).toBe("session_ended");
  });
});
