// Which cards on the main page an unsigned visitor sees: markdown documents only, whatever the visibility setting.
import { describe, expect, test } from "bun:test";
import { CARD_COLLECTION, cardRefs, publicDocuments } from "./public-page.ts";
import { PAGE_COLLECTION } from "./visibility.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
const SHORE = `at://${DID}/sh.unset.embed.image/3jzfcijpj2z2a`;
const NOTE = `at://${DID}/${CARD_COLLECTION}/3jzfcijpj2z2a`;
const PICTURES = `at://${DID}/${CARD_COLLECTION}/3jzfcijpj2z2b`;
const AGAIN = `at://${DID}/${CARD_COLLECTION}/3jzfcijpj2z2a`;
const OTHER = "at://did:plc:bbbbbbbbbbbbbbbbbbbbbbbb/sh.unset.card/3jzfcijpj2z2c";

const page = (cards: readonly string[], visibility?: string) => ({
  $type: PAGE_COLLECTION,
  ...(visibility === undefined ? {} : { visibility }),
  cards: cards.map((uri) => ({ uri })),
});

const note = (text: string) => ({
  $type: CARD_COLLECTION,
  content: { $type: "sh.unset.md.defs#document", text },
});

const pictures = {
  $type: CARD_COLLECTION,
  content: {
    $type: "sh.unset.card.pictures",
    images: [{ image: { uri: SHORE, cid: CID }, alt: "A shoreline" }],
  },
};

const readOf = (records: ReadonlyMap<string, unknown>) => {
  const seen: string[] = [];
  return {
    seen,
    read: async (collection: string, rkey: string) => {
      seen.push(`${collection}/${rkey}`);
      const key = collection === PAGE_COLLECTION ? "page" : `at://${DID}/${collection}/${rkey}`;
      const value = records.get(key);
      return value === undefined ? { ok: false as const, reason: "not_found" as const } : { ok: true as const, value };
    },
  };
};

describe("publicDocuments", () => {
  test("a public page returns its markdown cards, in order, and skips the other kinds", async () => {
    const records = new Map<string, unknown>([
      ["page", page([PICTURES, NOTE])],
      [NOTE, note("A day on the coast.")],
      [PICTURES, pictures],
    ]);
    const { read } = readOf(records);
    expect(await publicDocuments(DID, read)).toEqual({
      ok: true,
      documents: [{ text: "A day on the coast." }],
    });
  });

  test("the cards are read together, not one after another", async () => {
    const records = new Map<string, unknown>([
      ["page", page([NOTE, PICTURES])],
      [NOTE, note("A day on the coast.")],
      [PICTURES, pictures],
    ]);
    const { read } = readOf(records);
    let open = 0;
    let most = 0;
    const slow = async (collection: string, rkey: string) => {
      open += 1;
      most = Math.max(most, open);
      await Bun.sleep(1);
      open -= 1;
      return read(collection, rkey);
    };
    expect((await publicDocuments(DID, slow)).ok).toBe(true);
    expect(most).toBe(2);
  });

  test("a missing page is a profile with no cards, and a card named twice is shown once", async () => {
    const none = readOf(new Map());
    expect(await publicDocuments(DID, none.read)).toEqual({ ok: true, documents: [] });
    expect(none.seen).toEqual([`${PAGE_COLLECTION}/self`]);

    const records = new Map<string, unknown>([
      ["page", page([NOTE, AGAIN, OTHER, `at://${DID}/sh.unset.actor.profile/self`])],
      [NOTE, note("Once.")],
    ]);
    const { read, seen } = readOf(records);
    expect(await publicDocuments(DID, read)).toEqual({ ok: true, documents: [{ text: "Once." }] });
    expect(seen.filter((call) => call.startsWith(CARD_COLLECTION))).toEqual([`${CARD_COLLECTION}/3jzfcijpj2z2a`]);
  });

  test("each card carries its first entry's layout, and a card without one carries none", async () => {
    const MORE = `at://${DID}/${CARD_COLLECTION}/3jzfcijpj2z2d`;
    const LAST = `at://${DID}/${CARD_COLLECTION}/3jzfcijpj2z2e`;
    const records = new Map<string, unknown>([
      [
        "page",
        {
          $type: PAGE_COLLECTION,
          cards: [
            { uri: NOTE, layout: { x: 0, y: 0, w: 3, h: 2 } },
            { uri: PICTURES, layout: { x: 3, y: 0, w: 2, h: 1 } },
            { uri: AGAIN, layout: { x: 0, y: 4, w: 1, h: 1 } },
            { uri: MORE, layout: { x: 9, y: 0, w: 8, h: 1 } },
            { uri: LAST },
          ],
        },
      ],
      [NOTE, note("First.")],
      [PICTURES, pictures],
      [MORE, note("Under.")],
      [LAST, note("Last.")],
    ]);
    const { read } = readOf(records);
    expect(await publicDocuments(DID, read)).toEqual({
      ok: true,
      documents: [
        { text: "First.", layout: { x: 0, y: 0, w: 3, h: 2 } },
        // Past the grid's 5 columns: kept as stored, for the reader to clamp.
        { text: "Under.", layout: { x: 9, y: 0, w: 8, h: 1 } },
        { text: "Last." },
      ],
    });
  });

  test("the card list ignores the visibility setting", () => {
    expect(cardRefs(DID, page([NOTE, AGAIN, OTHER], "owner-only")).map((ref) => ref.uri)).toEqual([NOTE]);
  });

  test("the visibility setting is advisory: every level shows the markdown cards", async () => {
    for (const visibility of ["public", "signed-in", "owner-only", "friends"]) {
      const records = new Map<string, unknown>([
        ["page", page([NOTE], visibility)],
        [NOTE, note("Shown.")],
      ]);
      expect(await publicDocuments(DID, readOf(records).read)).toEqual({
        ok: true,
        documents: [{ text: "Shown." }],
      });
    }
  });

  test("a blank document is hidden, and a missing card is skipped", async () => {
    const records = new Map<string, unknown>([
      ["page", page([NOTE, PICTURES])],
      [NOTE, note("   \n")],
    ]);
    expect(await publicDocuments(DID, readOf(records).read)).toEqual({ ok: true, documents: [] });

    const later = readOf(
      new Map<string, unknown>([
        ["page", page([PICTURES, NOTE])],
        [NOTE, note("After the gap.")],
      ]),
    );
    expect(await publicDocuments(DID, later.read)).toEqual({ ok: true, documents: [{ text: "After the gap." }] });
  });

  test("other kinds of card are skipped, a kind this version does not know included, and so is a document that does not parse", async () => {
    const card = (rkey: string) => `at://${DID}/${CARD_COLLECTION}/${rkey}`;
    const body = (content: unknown) => ({ $type: CARD_COLLECTION, content });
    const records = new Map<string, unknown>([
      [
        "page",
        page([
          card("3jzfcijpj2z2d"),
          card("3jzfcijpj2z2e"),
          card("3jzfcijpj2z2f"),
          card("3jzfcijpj2z2g"),
          card("3jzfcijpj2z2h"),
          NOTE,
        ]),
      ],
      [card("3jzfcijpj2z2d"), body({ $type: "sh.unset.card.links", items: [{ uri: "https://example.com" }] })],
      [
        card("3jzfcijpj2z2e"),
        body({
          $type: "sh.unset.card.contact",
          buttons: [{ $type: "sh.unset.card.contact#link", uri: "https://example.com" }],
        }),
      ],
      [card("3jzfcijpj2z2f"), body({ $type: "sh.unset.card.projects", items: [{ title: "A talk" }] })],
      [card("3jzfcijpj2z2g"), note("![remote](https://example.com/a.png)")],
      [card("3jzfcijpj2z2h"), body({ $type: "com.example.card.weather", city: "Lisbon" })],
      [NOTE, note("Kept.")],
    ]);
    expect(await publicDocuments(DID, readOf(records).read)).toEqual({ ok: true, documents: [{ text: "Kept." }] });
  });

  test("a handle-form address names no card and is not read", async () => {
    const records = new Map<string, unknown>([
      ["page", page([`at://ada.example.com/${CARD_COLLECTION}/3jzfcijpj2z2a`])],
      [NOTE, note("Not by handle.")],
    ]);
    const { read, seen } = readOf(records);
    expect(await publicDocuments(DID, read)).toEqual({ ok: true, documents: [] });
    expect(seen).toEqual([`${PAGE_COLLECTION}/self`]);
  });

  test("a page or card the PDS could not return fails the read", async () => {
    const down = async () => ({ ok: false as const, reason: "unavailable" as const });
    expect(await publicDocuments(DID, down)).toEqual({ ok: false, reason: "unavailable" });
    const broken = async () => ({ ok: false as const, reason: "failed" as const });
    expect(await publicDocuments(DID, broken)).toEqual({ ok: false, reason: "failed" });

    const records = new Map<string, unknown>([["page", page([NOTE])]]);
    const read = async (collection: string) =>
      collection === PAGE_COLLECTION
        ? { ok: true as const, value: records.get("page") }
        : { ok: false as const, reason: "failed" as const };
    expect(await publicDocuments(DID, read)).toEqual({ ok: false, reason: "failed" });
  });
});
