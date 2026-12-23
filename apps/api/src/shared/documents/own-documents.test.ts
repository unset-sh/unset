import { describe, expect, test } from "bun:test";
import type { DocumentWrite } from "./page-commit.ts";
import type { Did } from "../identity/index.ts";
import type { CardRepo } from "./card-repo.ts";
import { type DocumentDraft, type DraftPictures, readOwnedDocuments, saveOwnedDocuments } from "./own-documents.ts";
import type { TextScreen } from "../text-safety/screen.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
const NEXT = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqj";
const NOTE = `at://${DID}/sh.unset.card/3jzfcijpj2z2a`;
const NOW = "2026-11-28T12:00:00.000Z";
const NEW = "3jzfcijpj2z2c";
const HEAD = "bafyreihead5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlq";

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

/** The cards the page names, each as `loadCard` answers it: the listing a PDS would give. */
async function listedCards(from: CardRepo, did: Did) {
  const loaded = await from.loadPage(did);
  const refs = loaded.ok ? ((loaded.value as { cards?: { uri: string }[] } | null)?.cards ?? []) : [];
  const records = [];
  for (const { uri } of refs) {
    const rkey = uri.split("/").pop() ?? "";
    const stored = await from.loadCard(did, rkey);
    if (stored.ok && stored.cid !== null) records.push({ rkey, cid: stored.cid, value: stored.value });
  }
  return records;
}

function repo(overrides: Partial<CardRepo> = {}): CardRepo {
  const built: CardRepo = {
    latestCommit: async () => ({ ok: true, cid: HEAD }),
    loadPage: async () => ({ ok: true, value: page }),
    loadCard: async () => ({ ok: true, value: card, cid: CID }),
    listRecords: async (did, collection) =>
      collection === "sh.unset.card" ? { ok: true, records: await listedCards(built, did) } : { ok: true, records: [] },
    allocateRkey: () => NEW,
    uploadPicture: () => {
      throw new Error("no picture is uploaded");
    },
    recordCid: () => {
      throw new Error("no record CID is computed");
    },
    applyWrites: async () => ({ ok: true, records: [{ rkey: NEW, cid: NEXT }] }),
    ...overrides,
  };
  return built;
}

describe("readOwnedDocuments", () => {
  test("each card carries its layout on the page", async () => {
    const placed = { ...page, cards: [{ uri: NOTE, layout: { x: 0, y: 0, w: 3, h: 2 } }] };
    const layout = { x: 0, y: 0, w: 3, h: 2 };
    expect(await readOwnedDocuments(repo({ loadPage: async () => ({ ok: true, value: placed }) }), DID)).toEqual({
      ok: true,
      cards: [{ kind: "text", rkey: "3jzfcijpj2z2a", cid: CID, text: "Shore", layout }],
    });
    expect(await readOwnedDocuments(repo(), DID)).toEqual({
      ok: true,
      cards: [{ kind: "text", rkey: "3jzfcijpj2z2a", cid: CID, text: "Shore" }],
    });
  });

  test("every card is listed in page order with its rkey, CID and body, an unknown kind without one", async () => {
    const LINKS = `at://${DID}/sh.unset.card/3jzfcijpj2z2l`;
    const UNKNOWN = `at://${DID}/sh.unset.card/3jzfcijpj2z2u`;
    const EMPTY = `at://${DID}/sh.unset.card/3jzfcijpj2z2e`;
    const BROKEN = `at://${DID}/sh.unset.card/3jzfcijpj2z2x`;
    const links = {
      ...card,
      surface: "plain",
      content: { $type: "sh.unset.card.links", items: [{ uri: "https://example.com", label: "Site" }] },
    };
    const unknown = { ...card, surface: "outlined", content: { $type: "com.example.card", text: "?" } };
    // A links card whose only link is not http(s): the link is dropped and the empty card is listed.
    const empty = { ...card, content: { $type: "sh.unset.card.links", items: [{ uri: "javascript:alert(1)" }] } };
    // A card that breaks the lexicon (links without items) stays hidden.
    const broken = { ...card, content: { $type: "sh.unset.card.links" } };
    const values: Record<string, unknown> = {
      "3jzfcijpj2z2a": card,
      "3jzfcijpj2z2l": links,
      "3jzfcijpj2z2u": unknown,
      "3jzfcijpj2z2e": empty,
      "3jzfcijpj2z2x": broken,
    };
    const result = await readOwnedDocuments(
      repo({
        loadPage: async () => ({
          ok: true,
          value: {
            ...page,
            cards: [
              { uri: LINKS, layout: { x: 0, y: 0, w: 1, h: 2 } },
              { uri: UNKNOWN },
              { uri: BROKEN },
              { uri: EMPTY },
              { uri: NOTE },
            ],
          },
        }),
        loadCard: async (_did, rkey) => ({ ok: true, value: values[rkey], cid: `bafyrei-${rkey}` }),
      }),
      DID,
    );
    expect(result).toEqual({
      ok: true,
      cards: [
        {
          kind: "links",
          rkey: "3jzfcijpj2z2l",
          cid: "bafyrei-3jzfcijpj2z2l",
          surface: "plain",
          layout: { x: 0, y: 0, w: 1, h: 2 },
          items: [{ uri: "https://example.com", label: "Site" }],
        },
        { kind: "unknown", rkey: "3jzfcijpj2z2u", cid: "bafyrei-3jzfcijpj2z2u", surface: "outlined" },
        { kind: "links", rkey: "3jzfcijpj2z2e", cid: "bafyrei-3jzfcijpj2z2e", items: [] },
        { kind: "text", rkey: "3jzfcijpj2z2a", cid: "bafyrei-3jzfcijpj2z2a", text: "Shore" },
      ],
    });
  });
});

test("the page's cards come from one listing, not a read per card", async () => {
  const listing = repo({
    loadCard: () => {
      throw new Error("no card is read on its own");
    },
    listRecords: async () => ({ ok: true, records: [{ rkey: "3jzfcijpj2z2a", cid: CID, value: card }] }),
  });
  expect(await readOwnedDocuments(listing, DID)).toEqual({
    ok: true,
    cards: [{ kind: "text", rkey: "3jzfcijpj2z2a", cid: CID, text: "Shore" }],
  });
});

test("each card carries its surface when it is one this version knows", async () => {
  for (const [surface, shown] of [
    ["outlined", { surface: "outlined" }],
    ["glass", {}],
  ] as const) {
    const styled = { ...card, surface };
    expect(
      await readOwnedDocuments(repo({ loadCard: async () => ({ ok: true, value: styled, cid: CID }) }), DID),
    ).toEqual({
      ok: true,
      cards: [{ kind: "text", rkey: "3jzfcijpj2z2a", cid: CID, text: "Shore", ...shown }],
    });
  }
});

test("a blank markdown card is listed", async () => {
  const blank = { ...card, content: { ...card.content, text: "  " } };
  expect(await readOwnedDocuments(repo({ loadCard: async () => ({ ok: true, value: blank, cid: CID }) }), DID)).toEqual(
    {
      ok: true,
      cards: [{ kind: "text", rkey: "3jzfcijpj2z2a", cid: CID, text: "  " }],
    },
  );
});

test("a card the lexicon accepts but whose body is broken is listed as unknown, and placed at the loosest limits", async () => {
  const ARTICLE = `at://${DID}/sh.unset.card/3jzfcijpj2z2r`;
  // Markdown whose picture is not a library image, and an article whose address is not http(s).
  const values: Record<string, unknown> = {
    "3jzfcijpj2z2a": { ...card, content: { ...card.content, text: "![x](https://example.com/x.png)" } },
    "3jzfcijpj2z2r": {
      ...card,
      surface: "plain",
      content: { $type: "sh.unset.card.article", uri: "javascript:alert(1)", title: "Essay" },
    },
  };
  const broken = repo({
    loadPage: async () => ({ ok: true, value: { ...page, cards: [{ uri: NOTE }, { uri: ARTICLE }] } }),
    loadCard: async (_did, rkey) => ({ ok: true, value: values[rkey], cid: CID }),
  });
  expect(await readOwnedDocuments(broken, DID)).toEqual({
    ok: true,
    cards: [
      { kind: "unknown", rkey: "3jzfcijpj2z2a", cid: CID },
      { kind: "unknown", rkey: "3jzfcijpj2z2r", cid: CID, surface: "plain" },
    ],
  });
  // An article is at least 2 wide; the loosest limits take 1×1.
  const placed = await saveOwnedDocuments(
    broken,
    DID,
    [{ rkey: "3jzfcijpj2z2r", cid: CID, place: true, layout: { x: 0, y: 0, w: 1, h: 1 } }],
    NOW,
  );
  expect(placed.refused).toEqual([]);
});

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
          rkey === "3jzfcijpj2z2a"
            ? { ok: true, value: card, cid: "bafyrei-other" }
            : { ok: false, failure: "not_found" },
      }),
      DID,
      [
        { rkey: "3jzfcijpj2z2a", cid: CID, text: "Later" },
        { rkey: "not-on-the-page", cid: CID, text: "No" },
      ],
      NOW,
    );
    expect(writes).toEqual([]);
    expect(result.conflicts).toEqual([{ rkey: "3jzfcijpj2z2a", index: 0 }]);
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
    expect(result.conflicts).toEqual([{ rkey: "3jzfcijpj2z2a", index: 0 }]);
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

  test("a save that appends a card keeps the layout of the cards already listed", async () => {
    const writes: DocumentWrite[][] = [];
    await saveOwnedDocuments(
      repo({
        loadPage: async () => ({
          ok: true,
          value: { ...page, cards: [{ uri: NOTE, layout: { x: 0, y: 0, w: 3, h: 2 } }] },
        }),
        applyWrites: async (_did, batch) => {
          writes.push([...batch]);
          return { ok: true, records: batch.map((write) => ({ rkey: write.rkey, cid: NEXT })) };
        },
      }),
      DID,
      [
        { rkey: "3jzfcijpj2z2a", cid: CID, text: "Shore, edited" },
        { rkey: "", cid: "", text: "A new shore" },
      ],
      NOW,
    );
    expect(writes[0]?.find((write) => write.collection === "sh.unset.actor.page")?.record?.cards).toEqual([
      { uri: NOTE, layout: { x: 0, y: 0, w: 3, h: 2 } },
      { uri: `at://${DID}/sh.unset.card/${NEW}` },
    ]);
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
    expect(writes[0]?.[0]?.record).not.toHaveProperty("surface");
    expect(writes[0]?.[1]?.record).toMatchObject({
      visibility: "signed-in",
      createdAt: "2026-10-01T00:00:00.000Z",
      note: "kept",
      cards: [{ uri: NOTE }, { uri: `at://${DID}/sh.unset.card/${NEW}` }],
    });
    expect(result.saved).toEqual([{ rkey: NEW, cid: NEXT, index: 0 }]);
  });

  test("content with an empty rkey creates a card of its kind, an empty list allowed, and answers its rkey and CID", async () => {
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      repo({
        applyWrites: async (_did, batch) => {
          writes.push([...batch]);
          return { ok: true, records: batch.map((write) => ({ rkey: write.rkey, cid: NEXT })) };
        },
      }),
      DID,
      [
        {
          rkey: "",
          cid: "",
          content: { kind: "links", items: [] },
          surface: "plain",
          layout: { x: 0, y: 1, w: 1, h: 2 },
        },
      ],
      NOW,
    );
    expect(result.refused).toEqual([]);
    expect(result.saved).toEqual([{ rkey: NEW, cid: NEXT, index: 0 }]);
    expect(writes[0]?.map((write) => `${write.op} ${write.collection} ${write.rkey}`)).toEqual([
      `create sh.unset.card ${NEW}`,
      "update sh.unset.actor.page self",
    ]);
    expect(writes[0]?.[0]?.record).toEqual({
      $type: "sh.unset.card",
      content: { $type: "sh.unset.card.links", items: [] },
      surface: "plain",
      createdAt: NOW,
    });
    expect(writes[0]?.[1]?.record?.cards).toEqual([
      { uri: NOTE },
      { uri: `at://${DID}/sh.unset.card/${NEW}`, layout: { x: 0, y: 1, w: 1, h: 2 } },
    ]);
  });

  test("a new card is refused as a content write is, or for a surface or size its kind does not take", async () => {
    const writes: string[] = [];
    const use = { image: { uri: `at://${DID}/sh.unset.embed.image/3jzfcijpj2z2i`, cid: CID }, alt: "A shoreline" };
    const result = await saveOwnedDocuments(
      repo({
        applyWrites: async () => {
          writes.push("called");
          return { ok: true, records: [] };
        },
      }),
      DID,
      [
        { rkey: "", cid: "", content: { kind: "pictures", images: [use] } },
        { rkey: "", cid: "", content: { kind: "article", uri: "ftp://example.com", title: "Essay" } },
        { rkey: "", cid: "", content: { kind: "code", text: "let x = 1" }, surface: "filled" },
        { rkey: "", cid: "", content: { kind: "skills", items: ["Svelte"] }, layout: { x: 0, y: 0, w: 5, h: 4 } },
        { rkey: "", cid: "", content: { kind: "skills", items: ["x".repeat(2000)] } },
      ],
      NOW,
    );
    expect(writes).toEqual([]);
    expect(result.saved).toEqual([]);
    expect(result.refused).toEqual([
      { rkey: "", index: 0, code: "image_new", field: "images/0" },
      { rkey: "", index: 1, code: "uri_scheme", field: "uri" },
      { rkey: "", index: 2, code: "surface_invalid" },
      { rkey: "", index: 3, code: "layout_invalid" },
      { rkey: "", index: 4, code: "text_too_long", field: "items/0" },
    ]);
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
    expect(result.unsaved).toEqual([
      { rkey: "3jzfcijpj2z2a", index: 0 },
      { rkey: "3jzfcijpj2z2b", index: 1 },
    ]);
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
    expect(result.unsaved).toEqual([
      { rkey: "3jzfcijpj2z2a", index: 0 },
      { rkey: "3jzfcijpj2z2b", index: 1 },
    ]);
    expect(result.stopped).toBe("session_ended");
  });

  test("the commit swaps on the head, which is read before the page and cards", async () => {
    const order: string[] = [];
    const swaps: string[] = [];
    await saveOwnedDocuments(
      repo({
        latestCommit: async () => {
          order.push("head");
          return { ok: true, cid: HEAD };
        },
        loadPage: async () => {
          order.push("page");
          return { ok: true, value: page };
        },
        loadCard: async () => {
          order.push("card");
          return { ok: true, value: card, cid: CID };
        },
        applyWrites: async (_did, batch, swapCommit) => {
          order.push("write");
          swaps.push(swapCommit);
          return { ok: true, records: batch.map((write) => ({ rkey: write.rkey, cid: NEXT })) };
        },
      }),
      DID,
      [{ rkey: "3jzfcijpj2z2a", cid: CID, text: "Later" }],
      NOW,
    );
    expect(order).toEqual(["head", "page", "card", "write"]);
    expect(swaps).toEqual([HEAD]);
  });

  test("a repo that moved past the head is a conflict for every draft in the commit, new ones by index", async () => {
    const result = await saveOwnedDocuments(
      repo({ applyWrites: async () => ({ ok: false, failure: "conflict" }) }),
      DID,
      [
        { rkey: "3jzfcijpj2z2a", cid: CID, text: "Later" },
        { rkey: "", cid: "", text: "A new shore" },
      ],
      NOW,
    );
    expect(result.conflicts).toEqual([
      { rkey: "3jzfcijpj2z2a", index: 0 },
      { rkey: "", index: 1 },
    ]);
    expect(result.unsaved).toEqual([]);
    expect(result.saved).toEqual([]);
  });

  test("a commit that may have landed is never unsaved, so a retry cannot create the card twice", async () => {
    const result = await saveOwnedDocuments(
      repo({ applyWrites: async () => ({ ok: false, failure: "unconfirmed" }) }),
      DID,
      [{ rkey: "", cid: "", text: "A new shore" }],
      NOW,
    );
    expect(result.unsaved).toEqual([]);
    expect(result.conflicts).toEqual([{ rkey: "", index: 0 }]);
  });

  test("a commit the PDS refused or never took (401, 403, 429, lock) is unsaved", async () => {
    for (const [failure, stopped] of [
      ["session_ended", "session_ended"],
      ["scope_missing", "scope_missing"],
      ["pds_unreachable", "pds_unreachable"],
      ["failed", undefined],
    ] as const) {
      const result = await saveOwnedDocuments(
        repo({ applyWrites: async () => ({ ok: false, failure }) }),
        DID,
        [{ rkey: "", cid: "", text: "A new shore" }],
        NOW,
      );
      expect(result.unsaved).toEqual([{ rkey: "", index: 0 }]);
      expect(result.conflicts).toEqual([]);
      expect(result.stopped).toBe(stopped);
    }
  });

  test("a head that cannot be read leaves every draft unsaved and reads nothing else", async () => {
    for (const failure of ["pds_unreachable", "session_ended"] as const) {
      const result = await saveOwnedDocuments(
        repo({
          latestCommit: async () => ({ ok: false, failure }),
          loadPage: async () => {
            throw new Error("read after a failed head");
          },
        }),
        DID,
        [
          { rkey: "3jzfcijpj2z2a", cid: CID, text: "Later" },
          { rkey: "", cid: "", text: "A new shore" },
        ],
        NOW,
      );
      expect(result.unsaved).toEqual([
        { rkey: "3jzfcijpj2z2a", index: 0 },
        { rkey: "", index: 1 },
      ]);
      expect(result.stopped).toBe(failure);
      expect(result.saved).toEqual([]);
    }
  });

  test("two new cards get their own rkeys, and a member with no page gets a first one listing both", async () => {
    const keys = ["3jzfcijpj2z2c", "3jzfcijpj2z2d"];
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      repo({
        loadPage: async () => ({ ok: true, value: null }),
        allocateRkey: () => keys.shift() ?? "",
        applyWrites: async (_did, batch) => {
          writes.push([...batch]);
          return { ok: true, records: batch.map((write) => ({ rkey: write.rkey, cid: NEXT })) };
        },
      }),
      DID,
      [
        { rkey: "", cid: "", text: "One" },
        { rkey: "", cid: "", text: "Two" },
      ],
      NOW,
    );
    expect(writes[0]?.map((write) => ({ op: write.op, collection: write.collection, rkey: write.rkey }))).toEqual([
      { op: "create", collection: "sh.unset.card", rkey: "3jzfcijpj2z2c" },
      { op: "create", collection: "sh.unset.card", rkey: "3jzfcijpj2z2d" },
      { op: "create", collection: "sh.unset.actor.page", rkey: "self" },
    ]);
    expect(writes[0]?.[2]?.record).toEqual({
      $type: "sh.unset.actor.page",
      cards: [{ uri: `at://${DID}/sh.unset.card/3jzfcijpj2z2c` }, { uri: `at://${DID}/sh.unset.card/3jzfcijpj2z2d` }],
      createdAt: NOW,
    });
    expect(result.saved).toEqual([
      { rkey: "3jzfcijpj2z2c", cid: NEXT, index: 0 },
      { rkey: "3jzfcijpj2z2d", cid: NEXT, index: 1 },
    ]);
  });

  test("a full page refuses the new cards as page_full and still saves the edit", async () => {
    const listed = Array.from({ length: 99 }, (_, index) => ({
      uri: `at://${DID}/sh.unset.card/3jzfcijpj2z${String(index).padStart(2, "2")}`,
    }));
    const keys = ["3jzfcijpj3z2c", "3jzfcijpj3z2d"];
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      repo({
        loadPage: async () => ({ ok: true, value: { ...page, cards: [{ uri: NOTE }, ...listed.slice(1)] } }),
        allocateRkey: () => keys.shift() ?? "",
        applyWrites: async (_did, batch) => {
          writes.push([...batch]);
          return { ok: true, records: batch.map((write) => ({ rkey: write.rkey, cid: NEXT })) };
        },
      }),
      DID,
      [
        { rkey: "", cid: "", text: "One" },
        { rkey: "3jzfcijpj2z2a", cid: CID, text: "Later" },
        { rkey: "", cid: "", text: "Two" },
      ],
      NOW,
    );
    expect(result.refused).toEqual([
      { rkey: "", index: 0, code: "page_full" },
      { rkey: "", index: 2, code: "page_full" },
    ]);
    expect(writes.map((batch) => batch.map((write) => write.rkey))).toEqual([["3jzfcijpj2z2a"]]);
    expect(result.saved).toEqual([{ rkey: "3jzfcijpj2z2a", cid: NEXT, index: 1 }]);
  });

  const OTHER = `at://${DID}/sh.unset.card/3jzfcijpj2z2b`;
  const PICTURE = { uri: `at://${DID}/sh.unset.card/3jzfcijpj2z2p` };
  // Each record answers its own CID, so a result matched to the wrong draft shows.
  const cidOf = (rkey: string) => `bafyrei-${rkey}`;
  const recording = (writes: DocumentWrite[][]): Partial<CardRepo> => ({
    applyWrites: async (_did, batch) => {
      writes.push([...batch]);
      return {
        ok: true,
        records: batch
          .filter((write) => write.op !== "delete")
          .map((write) => ({ rkey: write.rkey, cid: cidOf(write.rkey) })),
      };
    },
  });
  const pageOf = (cards: readonly unknown[]): Partial<CardRepo> => ({
    loadPage: async () => ({ ok: true, value: { ...page, cards } }),
  });
  const pictures = {
    ...card,
    content: {
      $type: "sh.unset.card.pictures",
      images: [{ image: { uri: `at://${DID}/sh.unset.embed.image/3jzfcijpj2z2i`, cid: CID }, alt: "A shoreline" }],
    },
  };
  const links = {
    ...card,
    content: { $type: "sh.unset.card.links", items: [{ uri: "https://example.com", label: "Site" }] },
  };
  const contact = {
    ...card,
    content: {
      $type: "sh.unset.card.contact",
      buttons: [{ $type: "sh.unset.card.contact#link", uri: "https://example.com" }],
    },
  };
  /** The card under each rkey: markdown unless named. */
  const cardsOf = (values: Readonly<Record<string, unknown>>): Partial<CardRepo> => ({
    loadCard: async (_did, rkey) => ({ ok: true, value: values[rkey] ?? card, cid: CID }),
  });

  test("a delete removes the card and its page entry in one commit", async () => {
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      repo({ ...pageOf([{ uri: NOTE }, { uri: OTHER }]), ...recording(writes) }),
      DID,
      [
        { rkey: "3jzfcijpj2z2a", cid: CID, delete: true },
        { rkey: "3jzfcijpj2z2b", cid: CID, text: "Shore" },
      ],
      NOW,
    );
    expect(writes).toHaveLength(1);
    expect(writes[0]?.map((write) => ({ op: write.op, collection: write.collection, rkey: write.rkey }))).toEqual([
      { op: "delete", collection: "sh.unset.card", rkey: "3jzfcijpj2z2a" },
      { op: "update", collection: "sh.unset.actor.page", rkey: "self" },
    ]);
    expect(writes[0]?.[1]?.record).toMatchObject({ visibility: "signed-in", note: "kept", cards: [{ uri: OTHER }] });
    expect(result.deleted).toEqual([{ rkey: "3jzfcijpj2z2a", index: 0 }]);
    expect(result.saved).toEqual([{ rkey: "3jzfcijpj2z2b", cid: CID, index: 1 }]);
  });

  test("a delete of a card changed since the editor opened it conflicts and deletes nothing", async () => {
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      repo({ loadCard: async () => ({ ok: true, value: card, cid: NEXT }), ...recording(writes) }),
      DID,
      [{ rkey: "3jzfcijpj2z2a", cid: CID, delete: true }],
      NOW,
    );
    expect(writes).toEqual([]);
    expect(result.conflicts).toEqual([{ rkey: "3jzfcijpj2z2a", index: 0 }]);
    expect(result.deleted).toEqual([]);
  });

  test("a delete in a commit the repo refused is a conflict", async () => {
    const result = await saveOwnedDocuments(
      repo({ applyWrites: async () => ({ ok: false, failure: "conflict" }) }),
      DID,
      [{ rkey: "3jzfcijpj2z2a", cid: CID, delete: true }],
      NOW,
    );
    expect(result.conflicts).toEqual([{ rkey: "3jzfcijpj2z2a", index: 0 }]);
    expect(result.deleted).toEqual([]);
  });

  test("a delete of a card not on the page is refused, and one of a links card deletes it", async () => {
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      repo({ ...pageOf([{ uri: NOTE }, PICTURE]), ...cardsOf({ "3jzfcijpj2z2p": links }), ...recording(writes) }),
      DID,
      [
        { rkey: "3jzfcijpj2z2p", cid: CID, delete: true },
        { rkey: "not-on-the-page", cid: CID, delete: true },
      ],
      NOW,
    );
    expect(result.refused).toEqual([{ rkey: "not-on-the-page", code: "not_listed", index: 1 }]);
    expect(result.deleted).toEqual([{ rkey: "3jzfcijpj2z2p", index: 0 }]);
    expect(writes[0]?.map((write) => `${write.op} ${write.rkey}`)).toEqual(["delete 3jzfcijpj2z2p", "update self"]);
    expect(writes[0]?.[1]?.record?.cards).toEqual([{ uri: NOTE }]);
  });

  test("a layout change alone rewrites the page and no card, and reports the card's CID unchanged", async () => {
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      repo(recording(writes)),
      DID,
      [{ rkey: "3jzfcijpj2z2a", cid: CID, text: "Shore", layout: { x: 2, y: 1, w: 3, h: 2 } }],
      NOW,
    );
    expect(writes).toHaveLength(1);
    expect(writes[0]).toEqual([
      {
        op: "update",
        collection: "sh.unset.actor.page",
        rkey: "self",
        record: { ...page, cards: [{ uri: NOTE, layout: { x: 2, y: 1, w: 3, h: 2 } }] },
      },
    ]);
    expect(result.saved).toEqual([{ rkey: "3jzfcijpj2z2a", cid: CID, index: 0 }]);
  });

  test("a save that changes nothing writes nothing", async () => {
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      repo({
        ...pageOf([{ uri: NOTE, layout: { x: 0, y: 0, w: 5, h: 1 } }, { uri: OTHER }]),
        loadCard: async () => ({ ok: true, value: { ...card, surface: "plain" }, cid: CID }),
        ...recording(writes),
      }),
      DID,
      [
        { rkey: "3jzfcijpj2z2a", cid: CID, text: "Shore", layout: { x: 0, y: 0, w: 5, h: 1 }, surface: "plain" },
        { rkey: "3jzfcijpj2z2b", cid: CID, text: "Shore", layout: null },
      ],
      NOW,
    );
    expect(writes).toEqual([]);
    expect(result.saved).toEqual([
      { rkey: "3jzfcijpj2z2a", cid: CID, index: 0 },
      { rkey: "3jzfcijpj2z2b", cid: CID, index: 1 },
    ]);
  });

  test("a surface change updates that card with its text and fields kept, and leaves the page", async () => {
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      repo(recording(writes)),
      DID,
      [{ rkey: "3jzfcijpj2z2a", cid: CID, text: "Shore", surface: "outlined" }],
      NOW,
    );
    expect(writes).toEqual([
      [{ op: "update", collection: "sh.unset.card", rkey: "3jzfcijpj2z2a", record: { ...card, surface: "outlined" } }],
    ]);
    expect(result.saved).toEqual([{ rkey: "3jzfcijpj2z2a", cid: cidOf("3jzfcijpj2z2a"), index: 0 }]);
  });

  test("filled on a card whose stored surface this version does not know keeps it, and writes nothing", async () => {
    const writes: DocumentWrite[][] = [];
    await saveOwnedDocuments(
      repo({
        loadCard: async () => ({ ok: true, value: { ...card, surface: "glass" }, cid: CID }),
        ...recording(writes),
      }),
      DID,
      [{ rkey: "3jzfcijpj2z2a", cid: CID, text: "Shore", surface: "filled" }],
      NOW,
    );
    expect(writes).toEqual([]);
  });

  test("a new card can be created with a surface and a layout, in the place the save gives it", async () => {
    const writes: DocumentWrite[][] = [];
    await saveOwnedDocuments(
      repo({ ...pageOf([{ uri: NOTE }, { uri: OTHER }]), ...recording(writes) }),
      DID,
      [
        { rkey: "", cid: "", text: "A new shore", surface: "plain", layout: { x: 0, y: 0, w: 2, h: 2 } },
        { rkey: "3jzfcijpj2z2a", cid: CID, text: "Shore" },
      ],
      NOW,
    );
    expect(writes[0]?.[0]?.record).toMatchObject({ surface: "plain", content: { text: "A new shore" } });
    // The new card takes the first named place; the card it moved down goes after the unnamed one.
    expect(writes[0]?.[1]?.record?.cards).toEqual([
      { uri: `at://${DID}/sh.unset.card/${NEW}`, layout: { x: 0, y: 0, w: 2, h: 2 } },
      { uri: OTHER },
      { uri: NOTE },
    ]);
  });

  test("a reorder keeps the cards the editor did not show, and a conflicted card, where they are", async () => {
    const writes: DocumentWrite[][] = [];
    const THIRD = `at://${DID}/sh.unset.card/3jzfcijpj2z2d`;
    const result = await saveOwnedDocuments(
      repo({
        ...pageOf([{ uri: NOTE }, PICTURE, { uri: OTHER }, { uri: THIRD }]),
        loadCard: async (_did, rkey) => ({ ok: true, value: card, cid: rkey === "3jzfcijpj2z2b" ? NEXT : CID }),
        ...recording(writes),
      }),
      DID,
      [
        { rkey: "3jzfcijpj2z2d", cid: CID, text: "Shore" },
        { rkey: "3jzfcijpj2z2b", cid: CID, text: "Shore" },
        { rkey: "3jzfcijpj2z2a", cid: CID, text: "Shore" },
      ],
      NOW,
    );
    expect(result.conflicts).toEqual([{ rkey: "3jzfcijpj2z2b", index: 1 }]);
    expect(writes[0]?.[0]?.record?.cards).toEqual([{ uri: THIRD }, PICTURE, { uri: OTHER }, { uri: NOTE }]);
  });

  test("a delete, an update and a create in one commit each get their own result", async () => {
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      repo({ ...pageOf([{ uri: NOTE }, { uri: OTHER }]), ...recording(writes) }),
      DID,
      [
        { rkey: "3jzfcijpj2z2a", cid: CID, delete: true },
        { rkey: "3jzfcijpj2z2b", cid: CID, text: "Shore, edited" },
        { rkey: "", cid: "", text: "A new shore" },
      ],
      NOW,
    );
    expect(writes[0]?.map((write) => `${write.op} ${write.rkey}`)).toEqual([
      "delete 3jzfcijpj2z2a",
      "update 3jzfcijpj2z2b",
      `create ${NEW}`,
      "update self",
    ]);
    expect(result.deleted).toEqual([{ rkey: "3jzfcijpj2z2a", index: 0 }]);
    expect(result.saved).toEqual([
      { rkey: "3jzfcijpj2z2b", cid: cidOf("3jzfcijpj2z2b"), index: 1 },
      { rkey: NEW, cid: cidOf(NEW), index: 2 },
    ]);
  });

  test("a full page refuses the new cards and still commits the delete", async () => {
    const digits = "abcdefghij";
    const listed = Array.from({ length: 100 }, (_, index) => ({
      uri: `at://${DID}/sh.unset.card/3jzfcijpj2z${digits[Math.floor(index / 10)]}${digits[index % 10]}`,
    }));
    const keys = ["3jzfcijpj3z2c", "3jzfcijpj3z2d"];
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      repo({ ...pageOf(listed), allocateRkey: () => keys.shift() ?? "", ...recording(writes) }),
      DID,
      [
        { rkey: "", cid: "", text: "One" },
        { rkey: "3jzfcijpj2zaa", cid: CID, delete: true },
        { rkey: "", cid: "", text: "Two" },
      ],
      NOW,
    );
    expect(result.refused).toEqual([
      { rkey: "", index: 0, code: "page_full" },
      { rkey: "", index: 2, code: "page_full" },
    ]);
    expect(writes.map((batch) => batch.map((write) => `${write.op} ${write.rkey}`))).toEqual([
      ["delete 3jzfcijpj2zaa", "update self"],
    ]);
    expect(writes[0]?.[1]?.record?.cards).toEqual(listed.slice(1));
    expect(result.deleted).toEqual([{ rkey: "3jzfcijpj2zaa", index: 1 }]);
  });

  test("a card named twice is refused the second time and the first still saves", async () => {
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      repo(recording(writes)),
      DID,
      [
        { rkey: "3jzfcijpj2z2a", cid: CID, text: "Later" },
        { rkey: "3jzfcijpj2z2a", cid: CID, delete: true },
      ],
      NOW,
    );
    expect(result.refused).toEqual([{ rkey: "3jzfcijpj2z2a", code: "card_repeated", index: 1 }]);
    expect(writes.map((batch) => batch.map((write) => `${write.op} ${write.rkey}`))).toEqual([
      ["update 3jzfcijpj2z2a"],
    ]);
    expect(result.saved).toEqual([{ rkey: "3jzfcijpj2z2a", cid: cidOf("3jzfcijpj2z2a"), index: 0 }]);
  });

  test("a place-only entry moves and lays out a card without writing it, in the order the save names", async () => {
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      repo({ ...pageOf([{ uri: NOTE }, { uri: OTHER }]), ...recording(writes) }),
      DID,
      [
        { rkey: "3jzfcijpj2z2b", cid: CID, place: true, layout: { x: 0, y: 0, w: 5, h: 2 } },
        { rkey: "3jzfcijpj2z2a", cid: CID, place: true },
      ],
      NOW,
    );
    expect(writes).toEqual([
      [
        {
          op: "update",
          collection: "sh.unset.actor.page",
          rkey: "self",
          record: { ...page, cards: [{ uri: OTHER, layout: { x: 0, y: 0, w: 5, h: 2 } }, { uri: NOTE }] },
        },
      ],
    ]);
    expect(result.saved).toEqual([
      { rkey: "3jzfcijpj2z2b", cid: CID, index: 0 },
      { rkey: "3jzfcijpj2z2a", cid: CID, index: 1 },
    ]);
  });

  describe("a card another editor moved since this one opened the page", () => {
    const opened = { x: 0, y: 0, w: 2, h: 2 };
    const theirs = { x: 3, y: 0, w: 2, h: 2 };
    const mine = { x: 1, y: 0, w: 2, h: 2 };
    const rkey = "3jzfcijpj2z2a";
    const saving = async (draft: object, layout: object | undefined) => {
      const writes: DocumentWrite[][] = [];
      const entry = { uri: NOTE, ...(layout === undefined ? {} : { layout }) };
      const result = await saveOwnedDocuments(
        repo({ ...pageOf([entry, { uri: OTHER }]), ...recording(writes) }),
        DID,
        [
          { rkey, cid: CID, layout: mine, ...draft } as DocumentDraft,
          { rkey: "3jzfcijpj2z2b", cid: CID, place: true, layout: { x: 0, y: 4, w: 2, h: 2 }, from: [null] },
        ],
        NOW,
      );
      const page_ = writes.flat().find((write) => write.collection === "sh.unset.actor.page");
      const cards = (page_ as { record?: { cards?: { uri: string; layout?: unknown }[] } } | undefined)?.record?.cards;
      return { result, wrote: writes.flat().length, place: cards?.find((card) => card.uri === NOTE)?.layout };
    };

    test.each([
      ["moves", { place: true }],
      ["words", { text: "My words" }],
      ["surface", { restyle: true, surface: "plain" }],
    ])("is a conflict, and neither its new place nor its %s are written over", async (_what, change) => {
      const { result, place, wrote } = await saving({ ...change, from: [opened] }, theirs);
      expect(result.conflicts).toEqual([{ rkey, index: 0 }]);
      // The card nobody else moved is saved, and only the page is written.
      expect(result.saved).toEqual([{ rkey: "3jzfcijpj2z2b", cid: CID, index: 1 }]);
      expect({ place, wrote }).toEqual({ place: theirs, wrote: 1 });
    });

    test("is no conflict where it already is, or at any place the editor knows of", async () => {
      for (const [from, stored] of [
        [[opened], opened],
        [[null], undefined],
        [[opened], mine],
        [[opened, theirs], theirs],
      ] as const) {
        const { result, place } = await saving({ place: true, from }, stored);
        expect(result.conflicts).toEqual([]);
        expect(place).toEqual(mine);
      }
      expect((await saving({ place: true, from: [null] }, opened)).result.conflicts).toHaveLength(1);
      expect((await saving({ place: true, from: [opened] }, undefined)).result.conflicts).toHaveLength(1);
    });

    test("is placed as before by an editor from before it said where it opened the card", async () => {
      expect((await saving({ place: true }, theirs)).place).toEqual(mine);
    });
  });

  test("a place-only entry with a removed layout drops it, and one that changes nothing writes nothing", async () => {
    const writes: DocumentWrite[][] = [];
    const laid = pageOf([{ uri: NOTE, layout: { x: 1, y: 0, w: 2, h: 1 } }]);
    await saveOwnedDocuments(
      repo({ ...laid, ...recording(writes) }),
      DID,
      [{ rkey: "3jzfcijpj2z2a", cid: CID, place: true }],
      NOW,
    );
    expect(writes).toEqual([]);
    await saveOwnedDocuments(
      repo({ ...laid, ...recording(writes) }),
      DID,
      [{ rkey: "3jzfcijpj2z2a", cid: CID, place: true, layout: null }],
      NOW,
    );
    expect(writes[0]?.[0]?.record?.cards).toEqual([{ uri: NOTE }]);
  });

  test("a place-only entry on a stale CID conflicts, and one on a card not listed is refused", async () => {
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      repo({ ...pageOf([{ uri: NOTE }, PICTURE]), ...cardsOf({ "3jzfcijpj2z2p": pictures }), ...recording(writes) }),
      DID,
      [
        { rkey: "3jzfcijpj2z2a", cid: NEXT, place: true, layout: { x: 0, y: 0, w: 2, h: 2 } },
        { rkey: "not-on-the-page", cid: CID, place: true },
      ],
      NOW,
    );
    expect(writes).toEqual([]);
    expect(result.conflicts).toEqual([{ rkey: "3jzfcijpj2z2a", index: 0 }]);
    expect(result.refused).toEqual([{ rkey: "not-on-the-page", code: "not_listed", index: 1 }]);
  });

  test("a place-only entry lays out a links card at a links card's sizes, without writing it", async () => {
    const writes: DocumentWrite[][] = [];
    // 1×4 is below a text card's 2×1 minimum and inside a links card's 1×1 to 2×4.
    const result = await saveOwnedDocuments(
      repo({ ...pageOf([{ uri: NOTE }, PICTURE]), ...cardsOf({ "3jzfcijpj2z2p": links }), ...recording(writes) }),
      DID,
      [
        { rkey: "3jzfcijpj2z2p", cid: CID, place: true, layout: { x: 0, y: 0, w: 1, h: 4 } },
        { rkey: "3jzfcijpj2z2a", cid: CID, place: true },
      ],
      NOW,
    );
    expect(result.refused).toEqual([]);
    expect(result.saved).toEqual([
      { rkey: "3jzfcijpj2z2p", cid: CID, index: 0 },
      { rkey: "3jzfcijpj2z2a", cid: CID, index: 1 },
    ]);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.map((write) => `${write.op} ${write.rkey}`)).toEqual(["update self"]);
    expect(writes[0]?.[0]?.record?.cards).toEqual([
      { uri: PICTURE.uri, layout: { x: 0, y: 0, w: 1, h: 4 } },
      { uri: NOTE },
    ]);
  });

  test("each kind's layout is checked against its own sizes, an unknown kind against the loosest of them", async () => {
    const unknown = { ...card, content: { $type: "com.example.card", text: "?" } };
    const result = await saveOwnedDocuments(
      repo({
        ...pageOf([{ uri: NOTE }, PICTURE, { uri: OTHER }]),
        ...cardsOf({ "3jzfcijpj2z2p": contact, "3jzfcijpj2z2b": unknown }),
      }),
      DID,
      [
        // A contact card is at most 3×1.
        { rkey: "3jzfcijpj2z2p", cid: CID, place: true, layout: { x: 0, y: 0, w: 4, h: 1 } },
        // A text card is at least 2×2.
        { rkey: "3jzfcijpj2z2a", cid: CID, place: true, layout: { x: 0, y: 1, w: 1, h: 1 } },
        // No kind is taller than 4 rows (text, links).
        { rkey: "3jzfcijpj2z2b", cid: CID, place: true, layout: { x: 0, y: 2, w: 1, h: 5 } },
      ],
      NOW,
    );
    expect(result.refused).toEqual([
      { rkey: "3jzfcijpj2z2p", code: "layout_invalid", index: 0 },
      { rkey: "3jzfcijpj2z2a", code: "layout_invalid", index: 1 },
      { rkey: "3jzfcijpj2z2b", code: "layout_invalid", index: 2 },
    ]);
    // The loosest limits run from 1×1 (most kinds' minimum) to 5×4 (text's maximum), on the five-column board.
    const unknownAt = (layout: { x: number; y: number; w: number; h: number }) =>
      saveOwnedDocuments(
        repo({ ...pageOf([{ uri: OTHER }]), ...cardsOf({ "3jzfcijpj2z2b": unknown }) }),
        DID,
        [{ rkey: "3jzfcijpj2z2b", cid: CID, place: true, layout }],
        NOW,
      );
    expect((await unknownAt({ x: 0, y: 0, w: 1, h: 1 })).refused).toEqual([]);
    expect((await unknownAt({ x: 1, y: 0, w: 5, h: 4 })).refused).toEqual([
      { rkey: "3jzfcijpj2z2b", code: "layout_invalid", index: 0 },
    ]);
    const fits = await saveOwnedDocuments(
      repo({ ...pageOf([PICTURE]), ...cardsOf({ "3jzfcijpj2z2p": contact }) }),
      DID,
      [{ rkey: "3jzfcijpj2z2p", cid: CID, place: true, layout: { x: 0, y: 0, w: 3, h: 1 } }],
      NOW,
    );
    expect(fits.refused).toEqual([]);
  });

  test("an unknown kind is placed and deleted like any card", async () => {
    const unknown = { ...card, content: { $type: "com.example.card", text: "?" } };
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      repo({
        ...pageOf([{ uri: NOTE }, PICTURE, { uri: OTHER }]),
        ...cardsOf({ "3jzfcijpj2z2p": unknown, "3jzfcijpj2z2b": unknown }),
        ...recording(writes),
      }),
      DID,
      [
        { rkey: "3jzfcijpj2z2b", cid: CID, place: true, layout: { x: 0, y: 0, w: 5, h: 4 } },
        { rkey: "3jzfcijpj2z2p", cid: CID, delete: true },
      ],
      NOW,
    );
    expect(result.refused).toEqual([]);
    expect(result.saved).toEqual([{ rkey: "3jzfcijpj2z2b", cid: CID, index: 0 }]);
    expect(result.deleted).toEqual([{ rkey: "3jzfcijpj2z2p", index: 1 }]);
    expect(writes[0]?.map((write) => `${write.op} ${write.rkey}`)).toEqual(["delete 3jzfcijpj2z2p", "update self"]);
    expect(writes[0]?.[1]?.record?.cards).toEqual([{ uri: NOTE }, { uri: OTHER, layout: { x: 0, y: 0, w: 5, h: 4 } }]);
  });

  test("a restyle writes only the surface, the content kept, and places the card", async () => {
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      repo({ ...pageOf([PICTURE, { uri: NOTE }]), ...cardsOf({ "3jzfcijpj2z2p": links }), ...recording(writes) }),
      DID,
      [{ rkey: "3jzfcijpj2z2p", cid: CID, restyle: true, surface: "outlined", layout: { x: 0, y: 0, w: 2, h: 2 } }],
      NOW,
    );
    expect(result.refused).toEqual([]);
    expect(result.saved).toEqual([{ rkey: "3jzfcijpj2z2p", cid: cidOf("3jzfcijpj2z2p"), index: 0 }]);
    expect(writes[0]?.map((write) => `${write.op} ${write.collection} ${write.rkey}`)).toEqual([
      "update sh.unset.card 3jzfcijpj2z2p",
      "update sh.unset.actor.page self",
    ]);
    expect(writes[0]?.[0]?.record).toEqual({ ...links, surface: "outlined" });
    expect(writes[0]?.[1]?.record?.cards).toEqual([
      { uri: PICTURE.uri, layout: { x: 0, y: 0, w: 2, h: 2 } },
      { uri: NOTE },
    ]);
  });

  test("a restyle of a markdown card keeps its text, and one to the stored surface writes nothing", async () => {
    const writes: DocumentWrite[][] = [];
    const styled = { ...card, surface: "plain" };
    const result = await saveOwnedDocuments(
      repo({ ...pageOf([{ uri: NOTE }, PICTURE]), ...cardsOf({ "3jzfcijpj2z2p": styled }), ...recording(writes) }),
      DID,
      [
        { rkey: "3jzfcijpj2z2a", cid: CID, restyle: true, surface: "outlined" },
        { rkey: "3jzfcijpj2z2p", cid: CID, restyle: true, surface: "plain" },
      ],
      NOW,
    );
    expect(result.saved).toEqual([
      { rkey: "3jzfcijpj2z2a", cid: cidOf("3jzfcijpj2z2a"), index: 0 },
      { rkey: "3jzfcijpj2z2p", cid: CID, index: 1 },
    ]);
    expect(writes).toEqual([
      [{ op: "update", collection: "sh.unset.card", rkey: "3jzfcijpj2z2a", record: { ...card, surface: "outlined" } }],
    ]);
  });

  test("filled on pictures or code, or a restyle of a kind this version does not know, is surface_invalid", async () => {
    const writes: DocumentWrite[][] = [];
    const code = { ...card, content: { $type: "sh.unset.card.code", text: "let x = 1" } };
    const unknown = { ...card, content: { $type: "com.example.card", text: "?" } };
    const result = await saveOwnedDocuments(
      repo({
        ...pageOf([PICTURE, { uri: NOTE }, { uri: OTHER }]),
        ...cardsOf({ "3jzfcijpj2z2p": pictures, "3jzfcijpj2z2a": code, "3jzfcijpj2z2b": unknown }),
        ...recording(writes),
      }),
      DID,
      [
        { rkey: "3jzfcijpj2z2p", cid: CID, restyle: true, surface: "filled" },
        { rkey: "3jzfcijpj2z2a", cid: CID, restyle: true, surface: "filled" },
        { rkey: "3jzfcijpj2z2b", cid: CID, restyle: true, surface: "plain" },
      ],
      NOW,
    );
    expect(writes).toEqual([]);
    expect(result.refused).toEqual([
      { rkey: "3jzfcijpj2z2p", code: "surface_invalid", index: 0 },
      { rkey: "3jzfcijpj2z2a", code: "surface_invalid", index: 1 },
      { rkey: "3jzfcijpj2z2b", code: "surface_invalid", index: 2 },
    ]);
    const framed = await saveOwnedDocuments(
      repo({ ...pageOf([PICTURE]), ...cardsOf({ "3jzfcijpj2z2p": pictures }), ...recording(writes) }),
      DID,
      [{ rkey: "3jzfcijpj2z2p", cid: CID, restyle: true, surface: "plain" }],
      NOW,
    );
    expect(framed.refused).toEqual([]);
    expect(writes[0]?.[0]?.record).toEqual({ ...pictures, surface: "plain" });
  });

  test("a restyle on a stale CID conflicts and writes nothing", async () => {
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      repo({
        ...pageOf([PICTURE]),
        loadCard: async () => ({ ok: true, value: links, cid: NEXT }),
        ...recording(writes),
      }),
      DID,
      [{ rkey: "3jzfcijpj2z2p", cid: CID, restyle: true, surface: "plain" }],
      NOW,
    );
    expect(writes).toEqual([]);
    expect(result.conflicts).toEqual([{ rkey: "3jzfcijpj2z2p", index: 0 }]);
    expect(result.saved).toEqual([]);
  });

  test("a links and a contact card's content is written with its surface and other fields kept", async () => {
    const writes: DocumentWrite[][] = [];
    const styled = { ...links, surface: "plain", content: { ...links.content, note: "kept" } };
    const result = await saveOwnedDocuments(
      repo({
        ...pageOf([PICTURE, { uri: OTHER }]),
        ...cardsOf({ "3jzfcijpj2z2p": styled, "3jzfcijpj2z2b": contact }),
        ...recording(writes),
      }),
      DID,
      [
        {
          rkey: "3jzfcijpj2z2p",
          cid: CID,
          content: {
            kind: "links",
            title: "Elsewhere",
            show: "icons",
            items: [{ uri: "https://example.org", label: "Org", icon: "website" }],
          },
          layout: { x: 0, y: 0, w: 2, h: 2 },
        },
        {
          rkey: "3jzfcijpj2z2b",
          cid: CID,
          content: {
            kind: "contact",
            heading: "Say hello",
            buttons: [
              { type: "email", address: "ada@example.com", label: "Write" },
              { type: "link", uri: "https://cal.example/ada", preset: "book-call" },
            ],
          },
        },
      ],
      NOW,
    );
    expect(result.refused).toEqual([]);
    expect(result.saved).toEqual([
      { rkey: "3jzfcijpj2z2p", cid: cidOf("3jzfcijpj2z2p"), index: 0 },
      { rkey: "3jzfcijpj2z2b", cid: cidOf("3jzfcijpj2z2b"), index: 1 },
    ]);
    expect(writes[0]?.map((write) => `${write.op} ${write.collection} ${write.rkey}`)).toEqual([
      "update sh.unset.card 3jzfcijpj2z2p",
      "update sh.unset.card 3jzfcijpj2z2b",
      "update sh.unset.actor.page self",
    ]);
    expect(writes[0]?.[0]?.record).toEqual({
      ...styled,
      content: {
        $type: "sh.unset.card.links",
        note: "kept",
        title: "Elsewhere",
        show: "icons",
        items: [{ uri: "https://example.org", label: "Org", icon: "website" }],
      },
    });
    expect(writes[0]?.[1]?.record).toEqual({
      ...contact,
      content: {
        $type: "sh.unset.card.contact",
        heading: "Say hello",
        buttons: [
          { $type: "sh.unset.card.contact#email", address: "ada@example.com", label: "Write" },
          { $type: "sh.unset.card.contact#link", uri: "https://cal.example/ada", preset: "book-call" },
        ],
      },
    });
  });

  test("content already stored writes no card, and a field the body leaves out is removed", async () => {
    const writes: DocumentWrite[][] = [];
    const titled = { ...links, content: { ...links.content, title: "Old" } };
    const same = await saveOwnedDocuments(
      repo({ ...pageOf([PICTURE]), ...cardsOf({ "3jzfcijpj2z2p": links }), ...recording(writes) }),
      DID,
      [
        {
          rkey: "3jzfcijpj2z2p",
          cid: CID,
          content: { kind: "links", items: [{ uri: "https://example.com", label: "Site" }] },
        },
      ],
      NOW,
    );
    expect(same.saved).toEqual([{ rkey: "3jzfcijpj2z2p", cid: CID, index: 0 }]);
    expect(writes).toEqual([]);
    await saveOwnedDocuments(
      repo({ ...pageOf([PICTURE]), ...cardsOf({ "3jzfcijpj2z2p": titled }), ...recording(writes) }),
      DID,
      [
        {
          rkey: "3jzfcijpj2z2p",
          cid: CID,
          content: { kind: "links", items: [{ uri: "https://example.com", label: "Site" }] },
        },
      ],
      NOW,
    );
    expect(writes[0]?.[0]?.record).toEqual(links);
  });

  test("content with a surface writes both in one record, and the stored surface alone writes nothing", async () => {
    const writes: DocumentWrite[][] = [];
    const items = [{ uri: "https://example.com", label: "Site" }];
    const both = await saveOwnedDocuments(
      repo({ ...pageOf([PICTURE]), ...cardsOf({ "3jzfcijpj2z2p": links }), ...recording(writes) }),
      DID,
      [{ rkey: "3jzfcijpj2z2p", cid: CID, content: { kind: "links", title: "New", items }, surface: "outlined" }],
      NOW,
    );
    expect(both.refused).toEqual([]);
    expect(writes[0]?.[0]?.record).toEqual({
      ...links,
      surface: "outlined",
      content: { ...links.content, title: "New" },
    });

    // Only the surface changed: the record is written with the content as stored.
    await saveOwnedDocuments(
      repo({ ...pageOf([PICTURE]), ...cardsOf({ "3jzfcijpj2z2p": links }), ...recording(writes) }),
      DID,
      [{ rkey: "3jzfcijpj2z2p", cid: CID, content: { kind: "links", items }, surface: "plain" }],
      NOW,
    );
    expect(writes[1]?.[0]?.record).toEqual({ ...links, surface: "plain" });

    // Filled is what a card with no stored surface draws, so nothing is written.
    const same = await saveOwnedDocuments(
      repo({ ...pageOf([PICTURE]), ...cardsOf({ "3jzfcijpj2z2p": links }), ...recording(writes) }),
      DID,
      [{ rkey: "3jzfcijpj2z2p", cid: CID, content: { kind: "links", items }, surface: "filled" }],
      NOW,
    );
    expect(same.saved).toEqual([{ rkey: "3jzfcijpj2z2p", cid: CID, index: 0 }]);
    expect(writes).toHaveLength(2);
  });

  test("content with a surface its kind does not offer is surface_invalid, and writes nothing", async () => {
    const writes: DocumentWrite[][] = [];
    const code = { ...card, content: { $type: "sh.unset.card.code", text: "let x = 1" } };
    const result = await saveOwnedDocuments(
      repo({ ...pageOf([PICTURE]), ...cardsOf({ "3jzfcijpj2z2p": code }), ...recording(writes) }),
      DID,
      [{ rkey: "3jzfcijpj2z2p", cid: CID, content: { kind: "code", text: "let y = 2" }, surface: "filled" }],
      NOW,
    );
    expect(result.refused).toEqual([{ rkey: "3jzfcijpj2z2p", index: 0, code: "surface_invalid" }]);
    expect(writes).toEqual([]);
  });

  test("content of another kind than the stored card's is kind_mismatch, and writes nothing", async () => {
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      repo({ ...pageOf([PICTURE, { uri: NOTE }]), ...cardsOf({ "3jzfcijpj2z2p": links }), ...recording(writes) }),
      DID,
      [
        { rkey: "3jzfcijpj2z2p", cid: CID, content: { kind: "contact", buttons: [] } },
        { rkey: "3jzfcijpj2z2a", cid: CID, content: { kind: "links", items: [] } },
      ],
      NOW,
    );
    expect(writes).toEqual([]);
    expect(result.refused).toEqual([
      { rkey: "3jzfcijpj2z2p", code: "kind_mismatch", index: 0 },
      { rkey: "3jzfcijpj2z2a", code: "kind_mismatch", index: 1 },
    ]);
  });

  test("a refused content field is named by its path, and the other drafts still save", async () => {
    const writes: DocumentWrite[][] = [];
    const site = { uri: "https://example.com" };
    const result = await saveOwnedDocuments(
      repo({
        ...pageOf([PICTURE, { uri: OTHER }, { uri: NOTE }]),
        ...cardsOf({ "3jzfcijpj2z2p": links, "3jzfcijpj2z2b": contact }),
        ...recording(writes),
      }),
      DID,
      [
        {
          rkey: "3jzfcijpj2z2p",
          cid: CID,
          content: { kind: "links", items: [site, site, { uri: "javascript:alert(1)" }] },
        },
        {
          rkey: "3jzfcijpj2z2b",
          cid: CID,
          content: { kind: "contact", buttons: [{ type: "email", address: "ada@example.com?cc=eve@example.com" }] },
        },
        { rkey: "3jzfcijpj2z2a", cid: CID, text: "Still saved" },
      ],
      NOW,
    );
    expect(result.refused).toEqual([
      { rkey: "3jzfcijpj2z2p", code: "uri_scheme", index: 0, field: "items/2/uri" },
      { rkey: "3jzfcijpj2z2b", code: "email_invalid", index: 1, field: "buttons/0/address" },
    ]);
    expect(result.saved).toEqual([{ rkey: "3jzfcijpj2z2a", cid: cidOf("3jzfcijpj2z2a"), index: 2 }]);
    expect(writes[0]?.map((write) => write.rkey)).toEqual(["3jzfcijpj2z2a"]);
  });

  test("a content write on a stale CID conflicts and writes nothing", async () => {
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      repo({
        ...pageOf([PICTURE]),
        loadCard: async () => ({ ok: true, value: links, cid: NEXT }),
        ...recording(writes),
      }),
      DID,
      [{ rkey: "3jzfcijpj2z2p", cid: CID, content: { kind: "links", items: [] } }],
      NOW,
    );
    expect(writes).toEqual([]);
    expect(result.conflicts).toEqual([{ rkey: "3jzfcijpj2z2p", index: 0 }]);
  });

  test("a card both edited and placed is refused the second time as card_repeated", async () => {
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      repo(recording(writes)),
      DID,
      [
        { rkey: "3jzfcijpj2z2a", cid: CID, text: "Later" },
        { rkey: "3jzfcijpj2z2a", cid: CID, place: true, layout: { x: 0, y: 0, w: 1, h: 1 } },
      ],
      NOW,
    );
    expect(result.refused).toEqual([{ rkey: "3jzfcijpj2z2a", code: "card_repeated", index: 1 }]);
    expect(writes.map((batch) => batch.map((write) => `${write.op} ${write.rkey}`))).toEqual([
      ["update 3jzfcijpj2z2a"],
    ]);
  });

  test("a create, an edit and a place-only entry laid out off the board or below a text card's size are refused", async () => {
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      repo({ ...pageOf([{ uri: NOTE }, { uri: OTHER }]), ...recording(writes) }),
      DID,
      [
        { rkey: "", cid: "", text: "New", layout: { x: 4, y: 0, w: 2, h: 2 } },
        { rkey: "3jzfcijpj2z2a", cid: CID, text: "Later", layout: { x: 0, y: 0, w: 1, h: 1 } },
        { rkey: "3jzfcijpj2z2b", cid: CID, place: true, layout: { x: 3, y: 2, w: 3, h: 2 } },
      ],
      NOW,
    );
    expect(result.refused).toEqual([
      { rkey: "", code: "layout_invalid", index: 0 },
      { rkey: "3jzfcijpj2z2a", code: "layout_invalid", index: 1 },
      { rkey: "3jzfcijpj2z2b", code: "layout_invalid", index: 2 },
    ]);
    expect(writes).toEqual([]);
    expect(result.saved).toEqual([]);
  });

  test("a layout inside the board saves beside a refused one", async () => {
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      repo({ ...pageOf([{ uri: NOTE }, { uri: OTHER }]), ...recording(writes) }),
      DID,
      [
        { rkey: "3jzfcijpj2z2a", cid: CID, place: true, layout: { x: 3, y: 0, w: 2, h: 4 } },
        { rkey: "3jzfcijpj2z2b", cid: CID, place: true, layout: { x: 0, y: 0, w: 2, h: 5 } },
      ],
      NOW,
    );
    expect(result.refused).toEqual([{ rkey: "3jzfcijpj2z2b", code: "layout_invalid", index: 1 }]);
    expect(result.saved).toEqual([{ rkey: "3jzfcijpj2z2a", cid: CID, index: 0 }]);
    expect(writes[0]?.[0]?.record?.cards).toEqual([{ uri: NOTE, layout: { x: 3, y: 0, w: 2, h: 4 } }, { uri: OTHER }]);
  });

  test("a stored layout below today's limits is kept as it is, and only a change to it is checked", async () => {
    const writes: DocumentWrite[][] = [];
    const small = { x: 0, y: 0, w: 1, h: 1 };
    const result = await saveOwnedDocuments(
      repo({ ...pageOf([{ uri: NOTE, layout: small }]), ...recording(writes) }),
      DID,
      [{ rkey: "3jzfcijpj2z2a", cid: CID, text: "Later", layout: small }],
      NOW,
    );
    expect(result.refused).toEqual([]);
    expect(result.saved).toEqual([{ rkey: "3jzfcijpj2z2a", cid: cidOf("3jzfcijpj2z2a"), index: 0 }]);
    expect(writes[0]?.map((write) => write.op)).toEqual(["update"]);
    const moved = await saveOwnedDocuments(
      repo(pageOf([{ uri: NOTE, layout: small }])),
      DID,
      [{ rkey: "3jzfcijpj2z2a", cid: CID, place: true, layout: { ...small, x: 1 } }],
      NOW,
    );
    expect(moved.refused).toEqual([{ rkey: "3jzfcijpj2z2a", code: "layout_invalid", index: 0 }]);
  });

  test("a card changed elsewhere or not on the page is refused for that before its layout", async () => {
    const result = await saveOwnedDocuments(
      repo(pageOf([{ uri: NOTE }])),
      DID,
      [
        { rkey: "3jzfcijpj2z2a", cid: "bafystale", place: true, layout: { x: 4, y: 0, w: 2, h: 2 } },
        { rkey: "3jzfcijpj2z2z", cid: CID, place: true, layout: { x: 4, y: 0, w: 2, h: 2 } },
      ],
      NOW,
    );
    expect(result.conflicts).toEqual([{ rkey: "3jzfcijpj2z2a", index: 0 }]);
    expect(result.refused).toEqual([{ rkey: "3jzfcijpj2z2z", code: "not_listed", index: 1 }]);
  });
});

describe("saveOwnedDocuments with draft pictures", () => {
  const RKEY = "3jzfcijpj2z2p";
  const IMAGE_RKEY = "3jzfcijpj2z2i";
  const DRAFT = "11111111-1111-4111-8111-111111111111";
  const IMAGE_CID = "bafyreigjanqq26oyaxpl7dyoow62sxcdd7rjpayxhaldi4eufqk44aoo2m";
  const FILE = {
    $type: "blob",
    ref: { $link: "bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy" },
    mimeType: "image/webp",
    size: 3,
  } as const;
  const stored = {
    ...card,
    content: {
      $type: "sh.unset.card.pictures",
      images: [{ image: { uri: `at://${DID}/sh.unset.embed.image/3jzfcijpj2z2h`, cid: CID }, alt: "A shoreline" }],
    },
  };
  const kept = { image: { uri: `at://${DID}/sh.unset.embed.image/3jzfcijpj2z2h`, cid: CID }, alt: "A shoreline" };
  const file = { webp: new Uint8Array([82, 73, 70]), width: 640, height: 480 };
  const drafts = (answer: typeof file | undefined | "unavailable") => {
    const asked: string[] = [];
    const saved: string[] = [];
    const pictures: DraftPictures = {
      draft: async (_did, id) => {
        asked.push(id);
        return typeof answer === "object" ? { ...answer, saved: async () => void saved.push(id) } : answer;
      },
    };
    return { asked, saved, pictures };
  };
  /** A repo whose page lists the pictures card, and whose commit answers each record's CID (images IMAGE_CID). */
  const pictureRepo = (writes: DocumentWrite[][], overrides: Partial<CardRepo> = {}) =>
    repo({
      loadPage: async () => ({ ok: true, value: { ...page, cards: [{ uri: `at://${DID}/sh.unset.card/${RKEY}` }] } }),
      loadCard: async () => ({ ok: true, value: stored, cid: CID }),
      allocateRkey: () => IMAGE_RKEY,
      uploadPicture: async () => ({ ok: true, file: FILE }),
      recordCid: async () => IMAGE_CID,
      applyWrites: async (_did, batch) => {
        writes.push([...batch]);
        return {
          ok: true,
          records: batch.map((write) => ({ rkey: write.rkey, cid: write.rkey === IMAGE_RKEY ? IMAGE_CID : NEXT })),
        };
      },
      ...overrides,
    });
  const save = (images: readonly unknown[]) => [
    { rkey: RKEY, cid: CID, content: { kind: "pictures", images } } as unknown as DocumentDraft,
  ];

  test("a_draft_becomes_a_library_image_in_the_same_commit_as_its_card", async () => {
    const writes: DocumentWrite[][] = [];
    const uploaded: Uint8Array[] = [];
    const { asked, saved, pictures } = drafts(file);
    const result = await saveOwnedDocuments(
      pictureRepo(writes, { uploadPicture: async (_did, webp) => (uploaded.push(webp), { ok: true, file: FILE }) }),
      DID,
      save([kept, { draft: DRAFT, alt: "Harbour", crop: { aspect: "1:1", x: 0, y: 0, width: 7500, height: 10000 } }]),
      NOW,
      pictures,
    );
    expect([asked, saved]).toEqual([[DRAFT], [DRAFT]]);
    expect(uploaded).toEqual([file.webp]);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.map((write) => [write.op, write.collection, write.rkey])).toEqual([
      ["update", "sh.unset.card", RKEY],
      ["create", "sh.unset.embed.image", IMAGE_RKEY],
    ]);
    expect(writes[0]?.[1]?.record).toEqual({
      $type: "sh.unset.embed.image",
      image: FILE,
      aspectRatio: { width: 640, height: 480 },
      createdAt: NOW,
    });
    expect((writes[0]?.[0]?.record as { content: { images: unknown[] } }).content.images).toEqual([
      kept,
      {
        image: { uri: `at://${DID}/sh.unset.embed.image/${IMAGE_RKEY}`, cid: IMAGE_CID },
        alt: "Harbour",
        crop: { aspect: "1:1", x: 0, y: 0, width: 7500, height: 10000 },
      },
    ]);
    expect(result.saved).toEqual([{ rkey: RKEY, cid: NEXT, index: 0 }]);
  });

  test("a_draft_of_a_file_the_store_already_holds_uses_that_record", async () => {
    const writes: DocumentWrite[][] = [];
    const { saved, pictures } = drafts(file);
    const held = {
      $type: "sh.unset.embed.image",
      image: FILE,
      aspectRatio: { width: 640, height: 480 },
      createdAt: NOW,
    };
    const result = await saveOwnedDocuments(
      pictureRepo(writes, {
        listRecords: async () => ({ ok: true, records: [{ rkey: "3jzfcijpj2z2w", cid: IMAGE_CID, value: held }] }),
      }),
      DID,
      save([kept, { draft: DRAFT, alt: "Harbour" }]),
      NOW,
      pictures,
    );
    expect(writes[0]?.map((write) => [write.op, write.collection])).toEqual([["update", "sh.unset.card"]]);
    expect((writes[0]?.[0]?.record as { content: { images: unknown[] } }).content.images).toEqual([
      kept,
      { image: { uri: `at://${DID}/sh.unset.embed.image/3jzfcijpj2z2w`, cid: IMAGE_CID }, alt: "Harbour" },
    ]);
    expect(saved).toEqual([DRAFT]);
    expect(result.saved).toEqual([{ rkey: RKEY, cid: NEXT, index: 0 }]);
  });

  test("a_new_pictures_card_publishes_its_drafts_in_the_same_commit", async () => {
    const writes: DocumentWrite[][] = [];
    const keys = [IMAGE_RKEY, NEW];
    const result = await saveOwnedDocuments(
      pictureRepo(writes, { allocateRkey: () => keys.shift() ?? "3jzfcijpj2z2x" }),
      DID,
      [
        {
          rkey: "",
          cid: "",
          content: { kind: "pictures", images: [{ draft: DRAFT, alt: "Harbour" }] },
        } as unknown as DocumentDraft,
      ],
      NOW,
      drafts(file).pictures,
    );
    expect(result.refused).toEqual([]);
    expect(writes[0]?.map((write) => [write.op, write.collection, write.rkey])).toEqual([
      ["create", "sh.unset.card", NEW],
      ["update", "sh.unset.actor.page", "self"],
      ["create", "sh.unset.embed.image", IMAGE_RKEY],
    ]);
    expect((writes[0]?.[0]?.record as { content: unknown }).content).toEqual({
      $type: "sh.unset.card.pictures",
      images: [{ image: { uri: `at://${DID}/sh.unset.embed.image/${IMAGE_RKEY}`, cid: IMAGE_CID }, alt: "Harbour" }],
    });
    expect(result.saved).toEqual([{ rkey: NEW, cid: NEXT, index: 0 }]);
  });

  test("a_draft_that_is_gone_is_refused_by_field_and_nothing_is_sent", async () => {
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      pictureRepo(writes, { uploadPicture: () => Promise.reject(new Error("no upload")) }),
      DID,
      save([kept, { draft: DRAFT, alt: "" }]),
      NOW,
      drafts(undefined).pictures,
    );
    expect(writes).toEqual([]);
    expect(result.refused).toEqual([{ rkey: RKEY, index: 0, code: "image_draft_missing", field: "images/1" }]);
  });

  test("a_draft_crop_that_does_not_keep_its_aspect_on_the_drafts_pixels_is_refused", async () => {
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      pictureRepo(writes),
      DID,
      // 640 by 480: a square window of the full width is 6400 by 4800 px parts, not square.
      save([kept, { draft: DRAFT, alt: "", crop: { aspect: "1:1", x: 0, y: 0, width: 10000, height: 10000 } }]),
      NOW,
      drafts(file).pictures,
    );
    expect(writes).toEqual([]);
    expect(result.refused).toEqual([{ rkey: RKEY, index: 0, code: "content_invalid", field: "images/1/crop" }]);
  });

  test("without_a_draft_store_a_draft_is_gone", async () => {
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(pictureRepo(writes), DID, save([{ draft: DRAFT, alt: "" }]), NOW);
    expect(result.refused).toEqual([{ rkey: RKEY, index: 0, code: "image_draft_missing", field: "images/0" }]);
  });

  test("a_draft_store_that_does_not_answer_leaves_the_card_unsaved", async () => {
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      pictureRepo(writes),
      DID,
      save([{ draft: DRAFT, alt: "" }]),
      NOW,
      drafts("unavailable").pictures,
    );
    expect(writes).toEqual([]);
    expect(result.unsaved).toEqual([{ rkey: RKEY, index: 0 }]);
    expect(result.stopped).toBeUndefined();
  });

  test.each(["conflict", "pds_unreachable"] as const)(
    "a draft whose commit ended in %s is not named as saved",
    async (failure) => {
      const { saved, pictures } = drafts(file);
      const result = await saveOwnedDocuments(
        pictureRepo([], { applyWrites: async () => ({ ok: false, failure }) }),
        DID,
        save([kept, { draft: DRAFT, alt: "Harbour" }]),
        NOW,
        pictures,
      );
      expect([result.saved, saved]).toEqual([[], []]);
    },
  );

  test("an_upload_the_grant_does_not_cover_stops_the_save", async () => {
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      pictureRepo(writes, { uploadPicture: async () => ({ ok: false, failure: "scope_missing" }) }),
      DID,
      save([{ draft: DRAFT, alt: "" }]),
      NOW,
      drafts(file).pictures,
    );
    expect(writes).toEqual([]);
    expect(result.unsaved).toEqual([{ rkey: RKEY, index: 0 }]);
    expect(result.stopped).toBe("scope_missing");
  });

  test("one_draft_used_twice_is_one_library_image", async () => {
    const writes: DocumentWrite[][] = [];
    const projects = {
      ...card,
      content: { $type: "sh.unset.card.projects", items: [{ title: "One" }, { title: "Two" }] },
    };
    const { asked, pictures } = drafts(file);
    const result = await saveOwnedDocuments(
      pictureRepo(writes, { loadCard: async () => ({ ok: true, value: projects, cid: CID }) }),
      DID,
      [
        {
          rkey: RKEY,
          cid: CID,
          content: {
            kind: "projects",
            items: [
              { title: "One", image: { draft: DRAFT, alt: "Front" } },
              { title: "Two", image: { draft: DRAFT, alt: "Back" } },
            ],
          },
        } as unknown as DocumentDraft,
      ],
      NOW,
      pictures,
    );
    expect(asked).toEqual([DRAFT]);
    expect(writes[0]?.filter((write) => write.collection === "sh.unset.embed.image")).toHaveLength(1);
    expect(result.saved).toEqual([{ rkey: RKEY, cid: NEXT, index: 0 }]);
  });

  test("a_commit_that_answers_another_image_cid_is_a_conflict", async () => {
    const writes: DocumentWrite[][] = [];
    const result = await saveOwnedDocuments(
      pictureRepo(writes, {
        applyWrites: async (_did, batch) => (
          writes.push([...batch]),
          { ok: true, records: batch.map((write) => ({ rkey: write.rkey, cid: NEXT })) }
        ),
      }),
      DID,
      save([{ draft: DRAFT, alt: "" }]),
      NOW,
      drafts(file).pictures,
    );
    expect(writes).toHaveLength(1);
    expect(result.saved).toEqual([]);
    expect(result.conflicts).toEqual([{ rkey: RKEY, index: 0 }]);
  });
});

describe("text checks", () => {
  const screening = (blocked: string) => {
    const checked: { rkey: string; cid: string }[] = [];
    const screen: TextScreen = {
      refuses: (write) => JSON.stringify(write.record).includes(blocked),
      saved: async (write, cid) => {
        checked.push({ rkey: write.rkey, cid });
      },
      settled: async () => {},
    };
    return { screen, checked };
  };

  test("a card the screen refuses is not written and is refused without a field; the others save", async () => {
    const { screen, checked } = screening("blocked.unset.test");
    let writes: readonly DocumentWrite[] = [];
    const result = await saveOwnedDocuments(
      repo({
        applyWrites: async (_did, given) => {
          writes = given;
          return { ok: true, records: [{ rkey: "3jzfcijpj2z2a", cid: NEXT }] };
        },
      }),
      DID,
      [
        { rkey: "", cid: "", text: "see https://blocked.unset.test/x" },
        { rkey: "3jzfcijpj2z2a", cid: CID, text: "Fine words" },
      ],
      NOW,
      undefined,
      screen,
    );
    expect(result.refused).toEqual([{ rkey: "", index: 0, code: "content_refused" }]);
    expect(result.saved).toEqual([{ rkey: "3jzfcijpj2z2a", cid: NEXT, index: 1 }]);
    expect(writes.map((write) => write.rkey)).toEqual(["3jzfcijpj2z2a"]);
    expect(checked).toEqual([{ rkey: "3jzfcijpj2z2a", cid: NEXT }]);
  });

  test("only records the commit wrote are checked, each with the CID it was stored under", async () => {
    const { screen, checked } = screening("never");
    await saveOwnedDocuments(
      repo({ applyWrites: async () => ({ ok: true, records: [{ rkey: "self", cid: NEXT }] }) }),
      DID,
      [{ rkey: "3jzfcijpj2z2a", cid: CID, place: true, layout: { x: 0, y: 0, w: 2, h: 2 } }],
      NOW,
      undefined,
      screen,
    );
    expect(checked).toEqual([{ rkey: "self", cid: NEXT }]);
  });

  test("a commit that did not land checks nothing", async () => {
    const { screen, checked } = screening("never");
    await saveOwnedDocuments(
      repo({ applyWrites: async () => ({ ok: false, failure: "conflict" }) }),
      DID,
      [{ rkey: "3jzfcijpj2z2a", cid: CID, text: "Other words" }],
      NOW,
      undefined,
      screen,
    );
    expect(checked).toEqual([]);
  });
});

describe("a new card under the key its editor chose", () => {
  const KEY = "3jzfcijpj2z2k";
  const OTHER = "3jzfcijpj2z2m";
  /** A PDS that keeps its cards and page, and refuses a create over a record as a repo does. */
  const pds = () => {
    const cards = new Map<string, { value: unknown; cid: string }>();
    let listing: unknown = null;
    let commits = 0;
    const store = repo({
      loadPage: async () => ({ ok: true, value: listing }),
      loadCard: async (_did, rkey) => {
        const found = cards.get(rkey);
        return found === undefined ? { ok: false, failure: "not_found" } : { ok: true, ...found };
      },
      applyWrites: async (_did, batch) => {
        if (batch.some((write) => write.op === "create" && cards.has(write.rkey)))
          return { ok: false, failure: "failed" };
        commits += 1;
        const records = [];
        for (const write of batch) {
          if (write.op === "delete") cards.delete(write.rkey);
          else {
            const cid = `cid-${write.rkey}-${commits}`;
            if (write.collection === "sh.unset.actor.page") listing = write.record;
            else cards.set(write.rkey, { value: write.record, cid });
            records.push({ rkey: write.rkey, cid });
          }
        }
        return { ok: true, records };
      },
    });
    const texts = () =>
      Object.fromEntries(
        [...cards].map(([rkey, { value }]) => [rkey, (value as { content: { text: string } }).content.text]),
      );
    return { store, cards, texts };
  };

  test("is made at that key, and sent again it is a conflict that writes nothing, its words changed or not", async () => {
    const { store, texts } = pds();
    const create = (text: string) => [{ rkey: "", cid: "", key: KEY, text }];
    const made = await saveOwnedDocuments(store, DID, create("First"), NOW);
    expect(made.saved).toEqual([{ rkey: KEY, cid: `cid-${KEY}-1`, index: 0 }]);
    for (const text of ["First", "First, then more"]) {
      const again = await saveOwnedDocuments(store, DID, create(text), NOW);
      expect(again).toMatchObject({ saved: [], conflicts: [{ rkey: "", index: 0 }] });
      expect(texts()).toEqual({ [KEY]: "First" });
    }
  });

  test("never writes over a card another app put there, on the page or not, and the save's other cards go through", async () => {
    const { store, cards, texts } = pds();
    cards.set(KEY, { value: { ...card, content: { ...card.content, text: "Theirs" } }, cid: "cid-theirs" });
    const result = await saveOwnedDocuments(
      store,
      DID,
      [
        { rkey: "", cid: "", key: KEY, content: { kind: "skills", items: ["Mine"] } },
        { rkey: "", cid: "", key: OTHER, text: "Also mine" },
      ],
      NOW,
    );
    expect(result.conflicts).toEqual([{ rkey: "", index: 0 }]);
    expect(result.saved).toEqual([{ rkey: OTHER, cid: `cid-${OTHER}-1`, index: 1 }]);
    expect(texts()).toEqual({ [KEY]: "Theirs", [OTHER]: "Also mine" });
  });

  test("named twice in one save is refused the second time", async () => {
    const { store, texts } = pds();
    const result = await saveOwnedDocuments(
      store,
      DID,
      [
        { rkey: "", cid: "", key: KEY, text: "One" },
        { rkey: "", cid: "", key: KEY, text: "Two" },
      ],
      NOW,
    );
    expect(result.refused).toEqual([{ rkey: "", index: 1, code: "card_repeated" }]);
    expect(texts()).toEqual({ [KEY]: "One" });
  });

  test("is not written when the PDS cannot say whether the key is free", async () => {
    const { store, texts } = pds();
    const unread = { ...store, loadCard: async () => ({ ok: false, failure: "pds_unreachable" }) as const };
    const result = await saveOwnedDocuments(unread, DID, [{ rkey: "", cid: "", key: KEY, text: "One" }], NOW);
    expect(result).toMatchObject({ saved: [], unsaved: [{ rkey: "", index: 0 }], stopped: "pds_unreachable" });
    expect(texts()).toEqual({});
  });

  test("whose commit gets no clear answer is told by its key: a conflict when a card is there, else not saved", async () => {
    // The PDS answers 500 to a create at a taken key, and to much else, so the answer alone says neither.
    const NEW = [{ rkey: "", cid: "", key: KEY, text: "One" }];
    for (const landed of [true, false]) {
      const { store, texts } = pds();
      const unclear = {
        ...store,
        applyWrites: async (...args: Parameters<typeof store.applyWrites>) => {
          if (landed) await store.applyWrites(...args);
          return { ok: false, failure: "unconfirmed" } as const;
        },
      };
      const result = await saveOwnedDocuments(unclear, DID, NEW, NOW);
      expect(result).toMatchObject(
        landed
          ? { saved: [], conflicts: [{ rkey: "", index: 0 }], unsaved: [] }
          : { saved: [], conflicts: [], unsaved: [{ rkey: "", index: 0 }], stopped: "pds_unreachable" },
      );
      expect(texts()).toEqual(landed ? { [KEY]: "One" } : {});
    }
  });
});
