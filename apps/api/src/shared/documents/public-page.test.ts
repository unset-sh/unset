// Which cards on the main page an unsigned visitor sees, whatever the visibility setting: every kind this version
// knows as `cards`.
import { heapStats } from "bun:jsc";
import { describe, expect, test } from "bun:test";
import {
  CARD_COLLECTION,
  cardRefs,
  parsedCard,
  presentCards,
  publicMember,
  publicPage,
  type PublicRecordRead,
} from "./public-page.ts";
import { ownerCardBody } from "../records/card-kinds.ts";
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

type Read = (collection: string, rkey: string) => Promise<PublicRecordRead>;

/** The read's markdown cards alone; "publicPage cards" below covers the other kinds. */
const textCards = async (did: string, read: Read) => {
  const result = await publicPage(did, read);
  return result.ok ? { ok: true, cards: result.cards.filter((card) => card.kind === "text") } : result;
};

describe("publicPage markdown cards", () => {
  test("a public page returns its markdown cards, in order, and skips the other kinds", async () => {
    const records = new Map<string, unknown>([
      ["page", page([PICTURES, NOTE])],
      [NOTE, note("A day on the coast.")],
      [PICTURES, pictures],
    ]);
    const { read } = readOf(records);
    expect(await textCards(DID, read)).toEqual({
      ok: true,
      cards: [{ sourceUri: NOTE, kind: "text", text: "A day on the coast." }],
    });
  });

  test("the cards are read together, at most eight at a time", async () => {
    const uris = Array.from(
      { length: 20 },
      (_, i) => `at://${DID}/${CARD_COLLECTION}/3jzfcijpj2za${"234567abcdefghijklmnopqrstuvwxyz"[i]}`,
    );
    const records = new Map<string, unknown>([["page", page(uris)], ...uris.map((uri) => [uri, note("x")] as const)]);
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
    const result = await publicPage(DID, slow);
    expect(result.ok && result.cards.length).toBe(20);
    expect(most).toBe(8);
  });

  test("a missing page is a profile with no cards, and a card named twice is shown once", async () => {
    const none = readOf(new Map());
    expect(await textCards(DID, none.read)).toEqual({ ok: true, cards: [] });
    expect(none.seen).toEqual([`${PAGE_COLLECTION}/self`]);

    const records = new Map<string, unknown>([
      ["page", page([NOTE, AGAIN, OTHER, `at://${DID}/sh.unset.actor.profile/self`])],
      [NOTE, note("Once.")],
    ]);
    const { read, seen } = readOf(records);
    expect(await textCards(DID, read)).toEqual({ ok: true, cards: [{ sourceUri: NOTE, kind: "text", text: "Once." }] });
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
    expect(await textCards(DID, read)).toEqual({
      ok: true,
      cards: [
        { sourceUri: NOTE, kind: "text", text: "First.", layout: { x: 0, y: 0, w: 3, h: 2 } },
        // Past the grid's 5 columns: kept as stored, for the reader to clamp.
        { sourceUri: MORE, kind: "text", text: "Under.", layout: { x: 9, y: 0, w: 8, h: 1 } },
        { sourceUri: LAST, kind: "text", text: "Last." },
      ],
    });
  });

  test("the card list ignores the visibility setting", () => {
    expect(cardRefs(DID, page([NOTE, AGAIN, OTHER], "owner-only")).map((ref) => ref.uri)).toEqual([NOTE]);
  });

  test("reading the cards leaves the visibility setting to the route: every level reads them", async () => {
    for (const visibility of ["public", "signed-in", "owner-only", "friends"]) {
      const records = new Map<string, unknown>([
        ["page", page([NOTE], visibility)],
        [NOTE, note("Shown.")],
      ]);
      expect(await textCards(DID, readOf(records).read)).toEqual({
        ok: true,
        cards: [{ sourceUri: NOTE, kind: "text", text: "Shown." }],
      });
    }
  });

  test("a blank document is hidden, and a missing card is skipped", async () => {
    const records = new Map<string, unknown>([
      ["page", page([NOTE, PICTURES])],
      [NOTE, note("   \n")],
    ]);
    expect(await textCards(DID, readOf(records).read)).toEqual({ ok: true, cards: [] });

    const later = readOf(
      new Map<string, unknown>([
        ["page", page([PICTURES, NOTE])],
        [NOTE, note("After the gap.")],
      ]),
    );
    expect(await textCards(DID, later.read)).toEqual({
      ok: true,
      cards: [{ sourceUri: NOTE, kind: "text", text: "After the gap." }],
    });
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
    expect(await textCards(DID, readOf(records).read)).toEqual({
      ok: true,
      cards: [{ sourceUri: NOTE, kind: "text", text: "Kept." }],
    });
  });

  test("a handle-form address names no card and is not read", async () => {
    const records = new Map<string, unknown>([
      ["page", page([`at://ada.example.com/${CARD_COLLECTION}/3jzfcijpj2z2a`])],
      [NOTE, note("Not by handle.")],
    ]);
    const { read, seen } = readOf(records);
    expect(await textCards(DID, read)).toEqual({ ok: true, cards: [] });
    expect(seen).toEqual([`${PAGE_COLLECTION}/self`]);
  });

  test("a page or card the PDS could not return fails the read", async () => {
    const down = async () => ({ ok: false as const, reason: "unavailable" as const });
    expect(await textCards(DID, down)).toEqual({ ok: false, reason: "unavailable" });
    const broken = async () => ({ ok: false as const, reason: "failed" as const });
    expect(await textCards(DID, broken)).toEqual({ ok: false, reason: "failed" });

    const records = new Map<string, unknown>([["page", page([NOTE])]]);
    const read = async (collection: string) =>
      collection === PAGE_COLLECTION
        ? { ok: true as const, value: records.get("page") }
        : { ok: false as const, reason: "failed" as const };
    expect(await textCards(DID, read)).toEqual({ ok: false, reason: "failed" });
  });
});

describe("publicPage cards", () => {
  const at = (rkey: string) => `at://${DID}/${CARD_COLLECTION}/${rkey}`;
  const body = (content: unknown, surface?: string) => ({
    $type: CARD_COLLECTION,
    ...(surface === undefined ? {} : { surface }),
    content,
  });
  const use = { image: { uri: SHORE, cid: CID }, alt: "A shoreline" };
  /** The cards a page of these records shows, each at its own rkey, in the order given. */
  const cardsOf = async (...contents: readonly unknown[]) => {
    const uris = contents.map((_, i) => at(`3jzfcijpj2z${String.fromCharCode(97 + i)}a`));
    const records = new Map<string, unknown>([
      ["page", page(uris)],
      ...uris.map((uri, i) => [uri, contents[i]] as const),
    ]);
    const result = await publicPage(DID, readOf(records).read);
    if (!result.ok) throw new Error(result.reason);
    // The following cases assert the public body shape; identity behavior has its own regression below.
    return presentCards(result.cards);
  };

  test("a text card has the pictures its words show, and not one it only lists", async () => {
    const LISTED = `at://${DID}/sh.unset.embed.image/3jzfcijpj2z2b`;
    const listed = { image: { uri: LISTED, cid: CID }, alt: "Not in the words" };
    // In words, code and links an address shows no picture.
    const text = `![Shore](${SHORE}) ${LISTED} \`![x](${LISTED})\` [x](${LISTED})`;
    const document = body({ $type: "sh.unset.md.defs#document", text, images: [listed, use] });
    const result = await publicPage(
      DID,
      readOf(
        new Map<string, unknown>([
          ["page", page([NOTE])],
          [NOTE, document],
        ]),
      ).read,
    );
    expect(result).toMatchObject({ ok: true, cards: [{ kind: "text", images: [use] }] });
    // The owner's editor has the card as it is, so that a save can take the entry away.
    expect(ownerCardBody(parsedCard(document) as never)).toMatchObject({ images: [listed, use] });
  });

  test("every kind the lexicon defines, in page order, with its layout and surface", async () => {
    const records = new Map<string, unknown>([
      [
        "page",
        {
          $type: PAGE_COLLECTION,
          cards: [{ uri: PICTURES, layout: { x: 0, y: 0, w: 2, h: 1 } }, { uri: NOTE }],
        },
      ],
      [NOTE, body({ $type: "sh.unset.md.defs#document", text: `![Shore](${SHORE})`, images: [use] }, "plain")],
      [PICTURES, pictures],
    ]);
    const result = await publicPage(DID, readOf(records).read);
    expect(result).toEqual({
      ok: true,
      cards: [
        {
          sourceUri: PICTURES,
          kind: "pictures",
          surface: "outlined",
          images: [use],
          layout: { x: 0, y: 0, w: 2, h: 1 },
        },
        { sourceUri: NOTE, kind: "text", surface: "plain", text: `![Shore](${SHORE})`, images: [use] },
      ],
      visibility: "public",
      noLevel: true,
    });

    const crop = { aspect: "1:1" as const, x: 0, y: 0, width: 5000, height: 5000 };
    expect(
      await cardsOf(
        body({ $type: "sh.unset.card.pictures", images: [{ ...use, crop }], show: "mosaic" }),
        body(
          {
            $type: "sh.unset.card.links",
            title: "Elsewhere",
            show: "icons",
            items: [
              { uri: "https://github.com/ada", label: "GitHub", description: "Code", icon: "github" },
              { uri: "https://ada.example" },
            ],
          },
          "outlined",
        ),
        body({
          $type: "sh.unset.card.contact",
          heading: "Say hello",
          text: "Open to work.",
          buttons: [
            { $type: "sh.unset.card.contact#link", uri: "https://cal.example/ada", preset: "book-call" },
            { $type: "sh.unset.card.contact#email", address: "ada@example.com", label: "Write" },
          ],
        }),
        body({ $type: "sh.unset.card.code", fileName: "headline.css", language: "css", text: "h1 { margin: 0 }" }),
        body({
          $type: "sh.unset.card.projects",
          title: "Work",
          show: "titles",
          items: [
            { title: "A talk", tag: "2026", description: "On coasts.", uri: "https://talks.example/a", image: use },
            { title: "A note" },
          ],
        }),
        body({ $type: "sh.unset.card.skills", items: ["Svelte", "Elysia"] }),
        body({
          $type: "sh.unset.card.article",
          uri: "https://blog.example/coasts",
          title: "On coasts",
          description: "A day out.",
          cover: use,
          publishedAt: "2026-11-30T10:00:00.000Z",
        }),
      ),
    ).toEqual([
      { kind: "pictures", surface: "outlined", images: [{ ...use, crop }], show: "mosaic" },
      {
        kind: "links",
        surface: "outlined",
        title: "Elsewhere",
        show: "icons",
        items: [
          { uri: "https://github.com/ada", label: "GitHub", description: "Code", icon: "github" },
          { uri: "https://ada.example" },
        ],
      },
      {
        kind: "contact",
        heading: "Say hello",
        text: "Open to work.",
        buttons: [
          { type: "link", uri: "https://cal.example/ada", preset: "book-call" },
          { type: "email", address: "ada@example.com", label: "Write" },
        ],
      },
      { kind: "code", surface: "outlined", fileName: "headline.css", language: "css", text: "h1 { margin: 0 }" },
      {
        kind: "projects",
        title: "Work",
        show: "titles",
        items: [
          { title: "A talk", tag: "2026", description: "On coasts.", uri: "https://talks.example/a", image: use },
          { title: "A note" },
        ],
      },
      { kind: "skills", items: ["Svelte", "Elysia"] },
      {
        kind: "article",
        uri: "https://blog.example/coasts",
        title: "On coasts",
        description: "A day out.",
        cover: use,
        publishedAt: "2026-11-30T10:00:00.000Z",
      },
    ]);
  });

  test("a kind this version does not know, and a card that breaks the lexicon, are skipped", async () => {
    expect(
      await cardsOf(
        body({ $type: "com.example.card.weather", city: "Lisbon" }),
        body({ $type: "sh.unset.card.code" }),
        body({ $type: "sh.unset.card.skills", items: ["x".repeat(401)] }),
        { content: "not an object" },
        body({ $type: "sh.unset.card.skills", items: ["Kept"] }),
      ),
    ).toEqual([{ kind: "skills", items: ["Kept"] }]);
  });

  test("a show, icon, preset or surface this version does not know is dropped", async () => {
    expect(
      await cardsOf(
        body({ $type: "sh.unset.card.pictures", images: [use], show: "slideshow" }, "glass"),
        body(
          { $type: "sh.unset.card.links", show: "grid", items: [{ uri: "https://a.example", icon: "myspace" }] },
          "glass",
        ),
        body({ $type: "sh.unset.card.projects", show: "cards", items: [{ title: "A talk" }] }),
        body({
          $type: "sh.unset.card.contact",
          buttons: [{ $type: "sh.unset.card.contact#link", uri: "https://a.example", preset: "donate", label: "Give" }],
        }),
      ),
    ).toEqual([
      { kind: "pictures", surface: "outlined", images: [use] },
      { kind: "links", items: [{ uri: "https://a.example" }] },
      { kind: "projects", items: [{ title: "A talk" }] },
      { kind: "contact", buttons: [{ type: "link", uri: "https://a.example", label: "Give" }] },
    ]);
  });

  test("pictures and code draw filled, absent or unknown as outlined; other kinds keep the surface they name", async () => {
    const shown = body({ $type: "sh.unset.card.pictures", images: [use] }, "filled");
    const code = (surface?: string) => body({ $type: "sh.unset.card.code", text: "x" }, surface);
    const skills = (surface?: string) => body({ $type: "sh.unset.card.skills", items: ["a"] }, surface);
    expect(
      (await cardsOf(shown, code("filled"), code(), code("plain"), skills("filled"), skills())).map(
        (card) => card.surface,
      ),
    ).toEqual(["outlined", "outlined", "outlined", "plain", "filled", undefined]);
  });

  test("a card that shows another account's library image is hidden", async () => {
    const theirs = {
      image: { uri: "at://did:plc:bbbbbbbbbbbbbbbbbbbbbbbb/sh.unset.embed.image/3jzfcijpj2z2a", cid: CID },
      alt: "",
    };
    const shown = await cardsOf(
      body({ $type: "sh.unset.card.pictures", images: [use, theirs] }),
      body({ $type: "sh.unset.card.article", uri: "https://blog.example/a", title: "Theirs", cover: theirs }),
      body({ $type: "sh.unset.card.projects", items: [{ title: "Theirs", image: theirs }] }),
      body({ $type: "sh.unset.card.article", uri: "https://blog.example/b", title: "Mine", cover: use }),
    );
    expect(shown.map((card) => card.kind === "article" && card.title)).toEqual(["Mine"]);
  });

  test("a link that is not http or https is dropped, and a card left with nothing to show is hidden", async () => {
    expect(
      await cardsOf(
        body({
          $type: "sh.unset.card.links",
          items: [{ uri: "javascript:alert(1)" }, { uri: "https://kept.example" }, { uri: "data:text/html,hi" }],
        }),
        body({ $type: "sh.unset.card.links", items: [{ uri: "javascript:alert(1)" }] }),
        body({
          $type: "sh.unset.card.contact",
          heading: "Hi",
          buttons: [{ $type: "sh.unset.card.contact#link", uri: "javascript:alert(1)" }],
        }),
        body({ $type: "sh.unset.card.projects", items: [{ title: "A talk", uri: "ftp://files.example/a" }] }),
        body({ $type: "sh.unset.card.article", uri: "javascript:alert(1)", title: "Not shown" }),
        body({ $type: "sh.unset.card.pictures", images: [] }),
        body({ $type: "sh.unset.card.skills", items: [] }),
        body({ $type: "sh.unset.card.code", text: "  \n" }),
        body({ $type: "sh.unset.card.contact", buttons: [] }),
      ),
    ).toEqual([
      { kind: "links", items: [{ uri: "https://kept.example" }] },
      { kind: "contact", heading: "Hi", buttons: [] },
      { kind: "projects", items: [{ title: "A talk" }] },
    ]);
  });
});

describe("publicMember", () => {
  const PROFILE = `at://${DID}/sh.unset.actor.profile/self`;

  test("a member with cards and no profile record is shown with an empty profile", async () => {
    const { read } = readOf(
      new Map<string, unknown>([
        ["page", page([NOTE])],
        [NOTE, note("Hello")],
      ]),
    );
    const member = await publicMember(DID, read);
    expect(member.ok && member.profile).toEqual({});
    expect(member.ok && member.cards.length).toBe(1);
  });

  test("an account with neither a profile nor a page is not_found", async () => {
    expect(await publicMember(DID, readOf(new Map()).read)).toEqual({ ok: false, reason: "not_found" });
  });

  test("a profile record with no page is shown with no cards, marked as no page yet", async () => {
    const { read } = readOf(new Map<string, unknown>([[PROFILE, { displayName: "Ada" }]]));
    expect(await publicMember(DID, read)).toEqual({
      ok: true,
      profileHad: null,
      profile: { displayName: "Ada" },
      cards: [],
      visibility: "public",
      noPage: true,
    });
  });

  test("a profile read the PDS could not answer fails the read", async () => {
    const read = async () => ({ ok: false as const, reason: "unavailable" as const });
    expect(await publicMember(DID, read)).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("the entries a reader keeps", () => {
  test("an entry left out is not read, and the page's own level comes with the cards", async () => {
    const records = new Map<string, unknown>([
      [
        "page",
        { ...page([NOTE, PICTURES], "signed-in"), cards: [{ uri: NOTE, visibility: "owner-only" }, { uri: PICTURES }] },
      ],
      [NOTE, note("Mine")],
      [PICTURES, pictures],
    ]);
    const { read, seen } = readOf(records);
    const result = await publicPage(DID, read, (ref) => ref.visibility === undefined);
    expect(result.ok && result.cards.map((card) => card.kind)).toEqual(["pictures"]);
    expect(result.ok && result.visibility).toBe("signed-in");
    expect(seen).not.toContain(`${CARD_COLLECTION}/3jzfcijpj2z2a`);
  });
});

test("internal card identities preserve distinct records with identical content", async () => {
  const records = new Map<string, unknown>([
    ["page", page([NOTE, PICTURES])],
    [NOTE, note("Same words")],
    [PICTURES, note("Same words")],
  ]);
  const result = await publicPage(DID, readOf(records).read);
  expect(result.ok && result.cards.map((card) => card.sourceUri)).toEqual([NOTE, PICTURES]);
  expect(result.ok && presentCards(result.cards)).toEqual([
    { kind: "text", text: "Same words" },
    { kind: "text", text: "Same words" },
  ]);
});

test("a page of cards that carry far more than a card holds only the cards in memory", async () => {
  const uris = Array.from({ length: 100 }, (_, at) => `at://${DID}/${CARD_COLLECTION}/3jzfcijpj2z${at + 100}`);
  const held = () => {
    Bun.gc(true);
    return heapStats().heapSize;
  };
  const before = held();
  let reads = 0;
  let grown = 0;
  const result = await publicPage(DID, async (collection) => {
    if (collection === PAGE_COLLECTION) return { ok: true, value: page(uris) };
    reads += 1;
    if (reads === uris.length) grown = held() - before;
    return {
      ok: true,
      value: { ...note(`Card ${reads}`), extra: JSON.parse(`[${"[],".repeat(20_000)}[]]`) as unknown },
    };
  });
  expect(result.ok && result.cards.length).toBe(100);
  // Each record fills 1.4 MB, and eight are read at once.
  expect(grown).toBeLessThan(40_000_000);
});
