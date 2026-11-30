import { describe, expect, test } from "bun:test";
import type { Did } from "../identity/index.ts";
import type { CardRepo } from "./card-repo.ts";
import { saveOwnedDocuments } from "./own-documents.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
const NOTE = `at://${DID}/sh.unset.card/3jzfcijpj2z2a`;

const page = { cards: [{ uri: NOTE }] };
const card = { $type: "sh.unset.card", content: { $type: "sh.unset.md.defs#document", text: "Shore" } };

function repo(overrides: Partial<CardRepo> = {}): CardRepo {
  return {
    loadPage: async () => ({ ok: true, value: page }),
    loadCard: async () => ({ ok: true, value: card, cid: CID }),
    replaceCard: async () => ({ ok: true, cid: "bafyrei-next" }),
    ...overrides,
  };
}

describe("saveOwnedDocuments", () => {
  test("an unlisted card is refused and a stale CID conflicts, with no write", async () => {
    const writes: string[] = [];
    const result = await saveOwnedDocuments(
      repo({
        replaceCard: async (_did, rkey) => {
          writes.push(rkey);
          return { ok: true, cid: "bafyrei-next" };
        },
        loadCard: async (_did, rkey) =>
          rkey === "3jzfcijpj2z2a"
            ? { ok: true, value: card, cid: "bafyrei-other" }
            : { ok: false, failure: "not_found" },
      }),
      DID,
      [
        { rkey: "3jzfcijpj2z2a", cid: CID, text: "Later" },
        { rkey: "not-on-the-page", cid: CID, text: "No" },
      ],
    );
    expect(writes).toEqual([]);
    expect(result.conflicts).toEqual(["3jzfcijpj2z2a"]);
    expect(result.refused).toEqual([{ rkey: "not-on-the-page", code: "not_listed" }]);
  });

  test("a PDS outage leaves that card and every later card unsaved", async () => {
    const result = await saveOwnedDocuments(
      repo({ loadPage: async () => ({ ok: false, failure: "pds_unreachable" }) }),
      DID,
      [
        { rkey: "3jzfcijpj2z2a", cid: CID, text: "Later" },
        { rkey: "3jzfcijpj2z2b", cid: CID, text: "After" },
      ],
    );
    expect(result.unsaved).toEqual(["3jzfcijpj2z2a", "3jzfcijpj2z2b"]);
    expect(result.stopped).toBe("pds_unreachable");
    expect(result.saved).toEqual([]);
  });
});
