// GET /users/:actor/profile is public. The resolver's handle string is returned as-is, including handle.invalid.
import { afterEach, describe, expect, jest, test } from "bun:test";
import { internalApi } from "../../app.ts";
import { problemOf } from "../../app-tests/test-deps/requests.ts";
import { testDeps } from "../../app-tests/test-deps/index.ts";
import { storeOf } from "../../app-tests/test-deps/pages.ts";
import {
  CARD_COLLECTION,
  type CardRef,
  forEveryone,
  type PublicCard,
  publicPage,
} from "../../shared/documents/public-page.ts";
import { PAGE_COLLECTION } from "../../shared/documents/visibility.ts";
import type { Authorizer } from "../../shared/authz/index.ts";
import type { Did } from "../../shared/identity/index.ts";
import { DISCOVERABILITY_OFF, type Discoverability } from "./discoverability/discoverability.ts";
import { DEFAULT_STYLE } from "../../shared/documents/style.ts";
import type { PrivatePagesPort, PublicProfilesPort } from "./contracts.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";

/** No member has made a Search and AI choice unless a test says so. */
const noChoices = { get: async () => DISCOVERABILITY_OFF };

/** The decision for a page everyone may read, asked by someone who may do nothing else. */
const openPage: Pick<Authorizer, "may"> = { may: async (_who, action) => (action === "read" ? "allow" : "deny") };

const get = (actor: string, read: PublicProfilesPort["read"], member = false) =>
  internalApi(
    testDeps({
      publicProfiles: { read },
      discoverability: noChoices,
      sessions: { current: async () => null },
      members: { has: async () => member, standing: async () => "known" },
      authorizer: openPage,
    }),
  ).handle(new Request(`http://backend/users/${actor}/profile`));

describe("GET /users/:actor/profile", () => {
  test("returns the resolver profile with no session", async () => {
    const response = await get(DID, async () => ({
      ok: true,
      profile: { did: DID, handle: "handle.invalid", displayName: "Ada" },
      visibility: "public",
      style: DEFAULT_STYLE,
      cards: [],
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      did: DID,
      handle: "handle.invalid",
      displayName: "Ada",
      cards: [],
      search: { indexable: false },
      style: DEFAULT_STYLE,
    });
  });

  test("a profile says nothing of its member being new, whether or not they saved records yet", async () => {
    const asked: string[] = [];
    const asNew = (read: PublicProfilesPort["read"]) =>
      internalApi(
        testDeps({
          publicProfiles: { read },
          discoverability: noChoices,
          sessions: { current: async () => null },
          members: { has: async () => true, standing: async () => "known" },
          trust: { ...testDeps().trust, newcomer: async (did) => asked.push(did) > 0 },
          authorizer: openPage,
        }),
      ).handle(new Request(`http://backend/users/${DID}/profile`));
    const page = await asNew(async () => ({
      ok: true,
      profile: { did: DID, handle: "ada.example.com" },
      visibility: "public",
      style: DEFAULT_STYLE,
      cards: [],
    }));
    expect(page.status).toBe(200);
    expect(await page.json()).not.toHaveProperty("newMember");
    const empty = await asNew(async () => ({
      ok: false,
      reason: "no_records",
      did: DID as Did,
      handle: "ada.example.com",
      style: DEFAULT_STYLE,
    }));
    expect(empty.status).toBe(200);
    expect(await empty.json()).not.toHaveProperty("newMember");
    expect(asked).toEqual([]);
  });

  test("the owner is told how many of their cards could not be shown, and nobody else is", async () => {
    const OTHER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
    const pageOf = (cards: Record<string, unknown>) =>
      publicPage(DID, async (collection, rkey) => {
        if (collection === PAGE_COLLECTION) {
          const listed = Object.keys(cards).map((key) => ({ uri: `at://${DID}/${CARD_COLLECTION}/${key}` }));
          return { ok: true, value: { $type: PAGE_COLLECTION, visibility: "public", cards: listed } };
        }
        return cards[rkey] === undefined ? { ok: false, reason: "not_found" } : { ok: true, value: cards[rkey] };
      });
    const text = { $type: CARD_COLLECTION, content: { $type: "sh.unset.md.defs#document", text: "Whole" } };
    const seenBy = async (viewer: string | null, broken: Record<string, unknown>) => {
      const open = await pageOf({ "3jzfcijpj2z2a": text, ...broken });
      const kept = await pageOf(broken);
      if (!open.ok || !kept.ok) throw new Error("the pages are there");
      const deps = testDeps();
      const response = await internalApi(
        testDeps({
          publicProfiles: {
            read: async () => ({ ...open, profile: { did: DID, handle: "ada.test" }, style: DEFAULT_STYLE }),
          },
          privatePages: { read: async () => ({ ...kept, listed: [] }) },
          cards: storeOf(DID, { "3jzfcijpj2z2a": "Whole", ...broken }),
          privateCards: storeOf(DID, broken),
          graph: { ...deps.graph, safety: async () => ({ ok: true, value: { blocked: false, muted: false } }) },
          discoverability: noChoices,
          sessions: { current: async () => (viewer === null ? null : { did: viewer, expiresAt: new Date() }) as never },
          authorizer: { may: async () => "allow" },
        }),
      ).handle(new Request(`http://backend/users/${DID}/profile`));
      expect(response.status).toBe(200);
      return (await response.json()) as { leftOut?: number; cards: unknown[] };
    };
    const broken = { "3jzfcijpj2z2b": undefined, "3jzfcijpj2z2c": { $type: CARD_COLLECTION, content: 7 } };
    expect(await seenBy(DID, broken)).toMatchObject({ leftOut: 4, cards: [{ text: "Whole" }] });
    expect(await seenBy(DID, {})).not.toHaveProperty("leftOut");
    for (const viewer of [OTHER, null]) expect(await seenBy(viewer, broken)).toEqual(await seenBy(viewer, {}));
  });

  test("a visitor's answer is the same with cards kept from them, with none, and when those cannot be read", async () => {
    const card = (rkey: string) => ({ uri: `at://${DID}/sh.unset.card/${rkey}` });
    const answer = async (
      entries: readonly Record<string, unknown>[],
      kept: Awaited<ReturnType<PrivatePagesPort["read"]>>,
    ) => {
      const page = await publicPage(
        DID,
        async (collection) => ({
          ok: true,
          value:
            collection === PAGE_COLLECTION
              ? { $type: PAGE_COLLECTION, visibility: "public", cards: entries }
              : { $type: CARD_COLLECTION, content: { $type: "sh.unset.md.defs#document", text: "Open" } },
        }),
        forEveryone,
      );
      if (!page.ok) throw new Error("the page is there");
      const app = internalApi(
        testDeps({
          publicProfiles: {
            read: async () => ({ ...page, ok: true, profile: { did: DID, handle: "ada.test" }, style: DEFAULT_STYLE }),
          },
          privatePages: { read: async () => kept },
          discoverability: noChoices,
          sessions: { current: async () => null },
          authorizer: openPage,
        }),
      );
      const response = await app.handle(new Request(`http://backend/users/${DID}/profile`));
      return [response.status, await response.text()];
    };
    const open = card("3jzfcijpj2z2a");
    const closed = { ...card("3jzfcijpj2z2b"), visibility: "followers" };
    const none = await answer([open], { ok: true, cards: [], listed: [] });
    expect(none[0]).toBe(200);
    expect(none[1]).toContain("Open");
    expect(await answer([open, closed], { ok: true, cards: [{ kind: "text", text: "Closed" }], listed: [] })).toEqual(
      none,
    );
    expect(await answer([open, closed], { ok: false, listed: null })).toEqual(none);
    const alone = { ...open, layout: { x: 0, y: 0, w: 5, h: 1 } };
    const above = { ...closed, layout: { x: 0, y: 0, w: 5, h: 2 } };
    const under = { ...open, layout: { x: 0, y: 2, w: 5, h: 1 } };
    const beside = { ...closed, layout: { x: 0, y: 0, w: 2, h: 1 } };
    expect(await answer([above, under], { ok: true, cards: [], listed: [] })).toEqual(
      await answer([alone], { ok: true, cards: [], listed: [] }),
    );
    const narrow = (x: number) => ({ ...open, layout: { x, y: 0, w: 2, h: 1 } });
    expect(await answer([beside, narrow(2)], { ok: true, cards: [], listed: [] })).toEqual(
      await answer([narrow(0)], { ok: true, cards: [], listed: [] }),
    );
  });

  test("a public card carries its record key, never its source address", async () => {
    const response = await get(DID, async () => ({
      ok: true,
      profile: { did: DID, handle: "ada.example.com" },
      visibility: "public",
      style: DEFAULT_STYLE,
      cards: [
        {
          kind: "text",
          text: "Public",
          sourceUri: `at://${DID}/sh.unset.card/internal`,
        },
      ],
    }));
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).not.toContain("sourceUri");
    expect(body).not.toContain("/sh.unset.card/internal");
    expect((JSON.parse(body) as { cards: unknown }).cards).toEqual([
      { kind: "text", text: "Public", rkey: "internal" },
    ]);
  });

  test("returns the markdown cards in order, as source text", async () => {
    const response = await get(DID, async () => ({
      ok: true,
      profile: {
        did: DID,
        handle: "ada.example.com",
        description: "Writes about coasts.",
      },
      visibility: "public",
      style: DEFAULT_STYLE,
      cards: [
        { kind: "text", text: "# First" },
        { kind: "text", text: "Second, with *emphasis*." },
      ],
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      did: DID,
      handle: "ada.example.com",
      description: "Writes about coasts.",
      cards: [
        { kind: "text", text: "# First" },
        { kind: "text", text: "Second, with *emphasis*." },
      ],
      search: { indexable: false },
      style: DEFAULT_STYLE,
    });
  });

  test("returns every card kind by kind, in order, with its layout and surface", async () => {
    const image = {
      image: {
        uri: `at://${DID}/sh.unset.embed.image/3jzfcijpj2z2a`,
        cid: "bafy",
      },
      alt: "A shoreline",
    };
    const cards: PublicCard[] = [
      {
        kind: "text",
        layout: { x: 0, y: 0, w: 2, h: 2 },
        text: "# First",
        images: [image],
      },
      {
        kind: "pictures",
        layout: { x: 0, y: 2, w: 5, h: 1 },
        surface: "outlined",
        images: [
          {
            ...image,
            crop: { aspect: "1:1", x: 0, y: 0, width: 5000, height: 5000 },
          },
        ],
        show: "mosaic",
      },
      {
        kind: "links",
        layout: { x: 0, y: 3, w: 2, h: 2 },
        surface: "plain",
        title: "Elsewhere",
        show: "icons",
        items: [{ uri: "https://a.example", icon: "github" }],
      },
      {
        kind: "contact",
        layout: { x: 2, y: 3, w: 3, h: 1 },
        heading: "Say hello",
        buttons: [
          { type: "link", uri: "https://cal.example", preset: "book-call" },
          { type: "email", address: "ada@example.com", label: "Write" },
        ],
      },
      {
        kind: "code",
        layout: { x: 0, y: 5, w: 5, h: 1 },
        surface: "outlined",
        fileName: "a.css",
        language: "css",
        text: "a { color: red }",
      },
      {
        kind: "projects",
        layout: { x: 0, y: 6, w: 5, h: 1 },
        show: "titles",
        items: [{ title: "A talk", tag: "2026", uri: "https://t.example", image }],
      },
      { kind: "skills", layout: { x: 0, y: 7, w: 3, h: 1 }, items: ["Svelte", "Elysia"] },
      {
        kind: "article",
        layout: { x: 0, y: 8, w: 4, h: 1 },
        uri: "https://blog.example/a",
        title: "On coasts",
        cover: image,
        publishedAt: "2026-11-30T10:00:00Z",
      },
    ];
    const response = await get(DID, async () => ({
      ok: true,
      profile: { did: DID, handle: "ada.example.com" },
      cards,
      visibility: "public",
      style: DEFAULT_STYLE,
    }));
    expect(response.status).toBe(200);
    expect(((await response.json()) as { cards: unknown }).cards).toEqual(cards);
  });

  test("a member who saved no profile or page yet has their handle and no cards; an account that never joined, none", async () => {
    const empty: PublicProfilesPort["read"] = async () => ({
      ok: false,
      reason: "no_records",
      did: DID as Did,
      handle: "ada.test",
      style: DEFAULT_STYLE,
    });
    const member = await get(DID, empty, true);
    expect(member.status).toBe(200);
    expect(await member.json()).toEqual({
      did: DID,
      handle: "ada.test",
      cards: [],
      restricted: true,
      unpublished: true,
      search: { indexable: false },
      style: DEFAULT_STYLE,
    });
    expect((await get(DID, empty, false)).status).toBe(404);
  });

  test("the member's look is given whatever the page's visibility", async () => {
    const style = { accent: "rose", typography: "classic" } as const;
    const shown = await get(DID, async () => ({
      ok: true,
      profile: { did: DID, handle: "ada.test" },
      visibility: "public",
      style,
      cards: [],
    }));
    expect(await shown.json()).toMatchObject({ style });
    const kept = await get(DID, async () => ({
      ok: true,
      profile: { did: DID, handle: "ada.test" },
      visibility: "public",
      style,
      cards: [],
      noPage: true,
    }));
    expect(await kept.json()).toMatchObject({
      restricted: true,
      unpublished: true,
      style,
    });
    const unpublished = await get(
      DID,
      async () => ({
        ok: false,
        reason: "no_records",
        did: DID as Did,
        handle: "ada.test",
        style,
      }),
      true,
    );
    expect(await unpublished.json()).toMatchObject({
      restricted: true,
      unpublished: true,
      style,
    });
  });

  test("a member with a profile and no page yet is private for now and unlisted", async () => {
    const response = await get(DID, async () => ({
      ok: true,
      profile: { did: DID, handle: "ada.test", displayName: "Ada" },
      visibility: "public",
      style: DEFAULT_STYLE,
      cards: [],
      noPage: true,
    }));
    expect(await response.json()).toEqual({
      did: DID,
      handle: "ada.test",
      displayName: "Ada",
      cards: [],
      restricted: true,
      unpublished: true,
      search: { indexable: false },
      style: DEFAULT_STYLE,
    });
  });

  test("an unknown actor and a missing record are the same not_found", async () => {
    const response = await get("nope.example", async () => ({
      ok: false,
      reason: "not_found",
    }));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      type: "about:blank",
      title: "Not Found",
      status: 404,
      code: "not_found",
    });
  });

  test("a lookup that cannot finish is 503 and not a missing profile", async () => {
    const response = await get(DID, async () => ({
      ok: false,
      reason: "unavailable",
    }));
    expect(response.status).toBe(503);
    expect(((await response.json()) as { code: string }).code).toBe("pds_unreachable");
  });

  test("an actor longer than a DID can be is refused before any lookup", async () => {
    let reads = 0;
    const response = await get("a".repeat(2049), async () => {
      reads += 1;
      return { ok: false, reason: "not_found" };
    });
    expect(response.status).toBe(422);
    expect(reads).toBe(0);
  });

  test("a page or card the PDS refused is 502 failed", async () => {
    const response = await get(DID, async () => ({
      ok: false,
      reason: "failed",
    }));
    expect(response.status).toBe(502);
    expect(((await response.json()) as { code: string }).code).toBe("failed");
  });
});

describe("who sees the page and its private cards", () => {
  const BOB = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
  const NOTE = { kind: "text", text: "Public" } as const;
  const MEMBERS = { kind: "text", text: "Members only" } as const;
  const MINE = { kind: "text", text: "Only me" } as const;
  const read =
    (visibility: "public" | "signed-in" | "owner-only"): PublicProfilesPort["read"] =>
    async () => ({
      ok: true,
      profile: { did: DID, handle: "ada.example.com" },
      cards: [NOTE],
      visibility,
      style: DEFAULT_STYLE,
    });
  // The space holds one card for signed-in members and one for the owner; `keep` picks.
  const space = (asked: string[]) => ({
    read: async (did: string, keep: (ref: { uri: string; rkey: string; visibility?: string }) => boolean) => {
      asked.push(did);
      return {
        ok: true as const,
        cards: [
          ...(keep({ uri: "", rkey: "card", visibility: "signed-in" }) ? [MEMBERS] : []),
          ...(keep({ uri: "", rkey: "card", visibility: "owner-only" }) ? [MINE] : []),
        ],
        listed: [],
      };
    },
  });
  const signedInMembers = new Set(["read_signed_in", "read"]);
  const as = async (
    viewer: string | null,
    visibility: "public" | "signed-in" | "owner-only",
    asked: string[] = [],
    blocks: "none" | "blocked" | "unreadable" = "none",
  ) => {
    const app = internalApi(
      testDeps({
        graph: {
          ...testDeps().graph,
          access: async () => ({
            ok: true,
            value: { closed: new Set(), sides: { ok: true, value: { follow: "none", friend: "none" } } },
          }),
          safety: async () =>
            blocks === "unreadable"
              ? { ok: false, failure: "pds_unreachable" }
              : {
                  ok: true,
                  value: { blocked: blocks === "blocked", muted: false },
                },
        } as never,
        publicProfiles: { read: read(visibility) },
        discoverability: noChoices,
        privatePages: space(asked),
        cards: storeOf(DID, { note: NOTE.text }),
        privateCards: storeOf(DID, { members: MEMBERS.text, mine: MINE.text }),
        sessions: {
          current: async () => (viewer === null ? null : { did: viewer, expiresAt: new Date() }) as never,
        },
        authorizer: {
          // The rules' answers: anyone reads a public page, and members what a public or signed-in page allows.
          may: async (principal, action) =>
            (visibility === "public" && action === "read") ||
            (principal.kind === "member" && visibility !== "owner-only" && signedInMembers.has(action))
              ? "allow"
              : "deny",
        },
      }),
    );
    const response = await app.handle(new Request(`http://backend/users/${DID}/profile`));
    return (await response.json()) as {
      cards: unknown[];
      restricted?: true;
      unpublished?: true;
    };
  };

  test("a visitor sees the public cards and the private page is never read", async () => {
    const asked: string[] = [];
    expect((await as(null, "public", asked)).cards).toEqual([NOTE]);
    expect(asked).toEqual([]);
  });

  test("a member sees the cards for signed-in members too, never the owner's own", async () => {
    expect((await as(BOB, "public")).cards).toEqual([NOTE, MEMBERS]);
  });

  test("the owner sees every card", async () => {
    expect((await as(DID, "owner-only")).cards).toEqual([{ ...NOTE, rkey: "note" }, MEMBERS, MINE]);
  });

  test("someone the owner blocked sees only the public cards, and no signed-in page; unreadable blocks count", async () => {
    expect((await as(BOB, "public", [], "blocked")).cards).toEqual([NOTE]);
    expect(await as(BOB, "signed-in", [], "blocked")).toMatchObject({
      cards: [],
      restricted: true,
    });
    expect((await as(BOB, "public", [], "unreadable")).cards).toEqual([NOTE]);
    expect((await as(DID, "owner-only", [], "blocked")).cards).toEqual([{ ...NOTE, rkey: "note" }, MEMBERS, MINE]);
  });

  test("a page kept from the caller shows its profile and no cards", async () => {
    expect(await as(null, "signed-in")).toMatchObject({
      cards: [],
      restricted: true,
    });
    expect(await as(BOB, "owner-only")).toMatchObject({
      cards: [],
      restricted: true,
      style: DEFAULT_STYLE,
    });
  });

  test("only a page its owner kept to themselves reads as not published yet", async () => {
    expect((await as(BOB, "owner-only")).unpublished).toBe(true);
    expect((await as(null, "signed-in")).unpublished).toBeUndefined();
    expect((await as(DID, "owner-only")).unpublished).toBe(true);
    expect((await as(DID, "public")).unpublished).toBeUndefined();
  });
});

describe("a signed-in reader while a data server does not answer", () => {
  const READER = "did:plc:bobbobbobbobbobbobbobbob";
  const PATIENCE_MS = 200;
  type Answer<T> = () => Promise<T>;
  type Cards = { readonly ok: true; readonly cards: readonly PublicCard[]; readonly listed: readonly CardRef[] };
  const silent = () => new Promise<never>(() => undefined);
  const after =
    <T>(ms: number, value: T): Answer<T> =>
    () =>
      Bun.sleep(ms).then(() => value);
  const NOTE = { kind: "text", text: "For everyone" } as const;
  const COPIED = { uri: `at://${DID}/sh.unset.card/followers`, rkey: "followers", visibility: "followers" };
  const FOR_FOLLOWERS: Cards = {
    ok: true,
    cards: [{ kind: "text", text: "PRIVATE for followers", sourceUri: COPIED.uri }],
    listed: [],
  };
  // The private page lists the card the followers hold a copy of.
  const FOR_MEMBERS: Cards = { ok: true, cards: [{ kind: "text", text: "PRIVATE for members" }], listed: [COPIED] };
  const mine = storeOf(DID, { members: "PRIVATE for members" });
  const open = { ok: true, value: { blocked: false, muted: false } };
  const follows = { ok: true, value: { follow: "accepted", friend: "none" } };
  /** A page asked for by `viewer`; each data server answers at once unless `servers` says otherwise. */
  const ask = (
    viewer: string,
    servers: {
      safety?: Answer<unknown>;
      side?: Answer<unknown>;
      space?: Answer<Cards>;
      members?: Answer<Cards>;
      own?: Answer<unknown>;
    },
    visibility: "public" | "signed-in" = "public",
    rest: Parameters<typeof testDeps>[0] = {},
  ) =>
    internalApi(
      testDeps({
        graph: {
          ...testDeps().graph,
          access: async () => ({
            ok: true,
            value: { closed: new Set(), sides: await (servers.side ?? after(0, follows))() },
          }),
          safety: servers.safety ?? after(0, open),
        } as never,
        publicProfiles: {
          read: async () => ({
            ok: true,
            profile: { did: DID, handle: "ada.example.com" },
            cards: visibility === "public" ? [NOTE] : [],
            visibility,
            style: DEFAULT_STYLE,
          }),
        },
        discoverability: noChoices,
        privatePages: { read: servers.members ?? after(0, FOR_MEMBERS) },
        cards: storeOf(DID, { note: NOTE.text }),
        privateCards: {
          ...mine,
          loadPage: async () => {
            await servers.own?.();
            return mine.loadPage?.(DID as Did) as never;
          },
        },
        audiencePages: {
          read: async (_viewer: Did, _owner: Did, audience: string) =>
            audience === "followers"
              ? (servers.space ?? after(0, FOR_FOLLOWERS))()
              : { ok: false, reason: "forbidden" },
        } as never,
        sessions: { current: async () => ({ did: viewer, expiresAt: new Date() }) as never },
        authorizer: { may: async () => "allow" },
        viewerPatienceMs: PATIENCE_MS,
        ...rest,
      }),
    ).handle(new Request(`http://backend/users/${DID}/profile`));
  const textsOf = async (response: Response) =>
    ((await response.json()) as { cards: { text: string }[] }).cards.map(({ text }) => text);

  test("one whose servers answer sees the private cards meant for them", async () => {
    expect(await textsOf(await ask(READER, {}))).toEqual([
      "For everyone",
      "PRIVATE for followers",
      "PRIVATE for members",
    ]);
  });

  afterEach(() => {
    // What a silent server left waiting goes with the case's own clock.
    jest.clearAllTimers();
    jest.useRealTimers();
  });
  /**
   * Asks for a page on a clock that only the test moves, so a busy machine cannot make one budget look like two. It is
   * there once the page's read has begun, and its budgets with it; `goBy` answers with the page if it came by then.
   */
  async function onOwnClock(
    viewer: string,
    servers: Parameters<typeof ask>[1],
    visibility: "public" | "signed-in",
    rest: Parameters<typeof testDeps>[0],
  ) {
    jest.useFakeTimers();
    const begun = Promise.withResolvers<void>();
    const current = async () => {
      begun.resolve();
      return { did: viewer, expiresAt: new Date() } as never;
    };
    let answer: Response | undefined;
    void ask(viewer, servers, visibility, { ...rest, sessions: { current } }).then(
      (response) => void (answer = response),
    );
    await begun.promise;
    return async (ms: number) => {
      await jest.advanceTimersByTimeAsync(ms);
      return answer;
    };
  }

  const LATE = PATIENCE_MS + 100;
  test.each([
    ["the owner's never says who is blocked", { safety: silent }],
    ["the reader's never says whom they follow", { side: silent }],
    ["the followers' space never answers", { space: silent }],
    ["the cards for members never come", { members: silent }],
    ["who is blocked comes late", { safety: after(LATE, open) }],
    ["the followers' cards come late", { space: after(LATE, FOR_FOLLOWERS) }],
    ["the cards for members come late", { members: after(LATE, FOR_MEMBERS) }],
    ["both come late", { space: after(LATE, FOR_FOLLOWERS), members: after(LATE, FOR_MEMBERS) }],
  ])("a public page shows exactly what a visitor sees: %s", async (_name, servers) => {
    const response = await ask(READER, servers);
    expect(response.status).toBe(200);
    // Whatever arrives before the answer is read must not join it either.
    await Bun.sleep(200);
    const body = await response.text();
    expect(body).not.toContain("PRIVATE");
    expect(JSON.parse(body)).toMatchObject({ cards: [NOTE] });
    expect(JSON.parse(body)).not.toHaveProperty("restricted");
  });

  test("the owner waits for their own private cards and is never shown a visitor's page instead", async () => {
    expect(await textsOf(await ask(DID, { own: after(LATE, undefined) }))).toEqual([
      "For everyone",
      "PRIVATE for members",
    ]);
    const waiting = ask(DID, { own: silent });
    expect(await Promise.race([waiting.then(() => "answered"), after(LATE + 200, "waiting")()])).toBe("waiting");
  });

  test("a page for signed-in members opens to nobody without an answer about blocks", async () => {
    const waiting = ask(READER, { safety: silent }, "signed-in");
    expect(await Promise.race([waiting.then(() => "answered"), after(LATE + 200, "waiting")()])).toBe("waiting");
  });

  test.each<[string, string, Parameters<typeof ask>[1], "public" | "signed-in"]>([
    ["the cards for members never come", READER, { members: silent }, "signed-in"],
    ["the cards for members come late", READER, { members: after(400, FOR_MEMBERS) }, "signed-in"],
    ["who is blocked is never said", READER, { safety: silent }, "signed-in"],
    ["the owner's own server never answers them", DID, { own: silent }, "public"],
  ])("a page that is not public is given up after its one time: %s", async (_what, viewer, servers, visibility) => {
    const goBy = await onOwnClock(viewer, servers, visibility, { readMs: 250 });
    expect(await goBy(249)).toBeUndefined();
    const response = await goBy(1);
    expect(response?.status).toBe(503);
    expect(await problemOf(response as Response)).toMatchObject({ code: "pds_unreachable" });
  });

  test("a page whose data server never answers is given up by the real clock as well", async () => {
    // Without its budget it would wait for as long as the test may take.
    const response = await ask(READER, { members: silent }, "signed-in", { readMs: 50 });
    expect(response.status).toBe(503);
  }, 30_000);

  test("a last look that comes too late gives nothing of the page", async () => {
    const response = await ask(READER, {}, "signed-in", {
      readMs: 200,
      narrowings: {
        ...testDeps().narrowings,
        lastLook: async () => {
          await Bun.sleep(300);
          return { changes: [], owner: "member", reader: "member" };
        },
      },
    });
    expect([response.status, (await response.text()).includes("PRIVATE")]).toEqual([503, false]);
  });

  test("a page that changes meanwhile is read again within the same wait", async () => {
    let reads = 0;
    const goBy = await onOwnClock(READER, { space: silent }, "public", {
      viewerPatienceMs: 1_000,
      publicProfiles: {
        read: async () => {
          reads += 1;
          return {
            ok: true,
            profile: { did: DID, handle: "ada.example.com" },
            cards: [NOTE],
            visibility: "public",
            style: DEFAULT_STYLE,
            // The second read already accounts for the change.
            changes: new Set(reads === 1 ? [] : ["change"]),
          };
        },
      },
      narrowings: {
        ...testDeps().narrowings,
        lastLook: async () => ({ changes: ["change"], owner: "member", reader: "member" }),
      },
    });
    expect([await goBy(999), reads]).toEqual([undefined, 1]);
    // The second read finds the wait used up, and is answered at once.
    const response = await goBy(10);
    expect([response?.status, reads]).toEqual([200, 2]);
    expect(await textsOf(response as Response)).toEqual(["For everyone"]);
  });
});

describe("how the public page meets search", () => {
  const CHOSEN: Discoverability = {
    searchEngines: true,
    aiSearch: false,
    title: "Ada — coastal notes",
    description: "Notes on coasts.",
  };
  const page = async (
    visibility: "public" | "signed-in" | "owner-only",
    choices: () => Promise<Discoverability>,
    asked: string[] = [],
    authorizer = openPage,
  ) => {
    const app = internalApi(
      testDeps({
        publicProfiles: {
          read: async () => ({
            ok: true,
            profile: { did: DID, handle: "ada.example.com" },
            cards: [],
            visibility,
            style: DEFAULT_STYLE,
          }),
        },
        discoverability: {
          get: async (did) => {
            asked.push(did);
            return choices();
          },
        },
        sessions: { current: async () => null },
        authorizer,
      }),
    );
    const response = await app.handle(new Request(`http://backend/users/${DID}/profile`));
    expect(response.status).toBe(200);
    return ((await response.json()) as { search: unknown }).search;
  };

  test("a public page whose member let search engines list it is indexable, with their override", async () => {
    expect(await page("public", async () => CHOSEN)).toEqual({
      indexable: true,
      title: CHOSEN.title,
      description: CHOSEN.description,
    });
  });

  test("a public page the authorizer keeps from its reader is not indexable, and its override stays unpublished", async () => {
    expect(await page("public", async () => CHOSEN, [], { may: async () => "deny" })).toEqual({ indexable: false });
  });

  test("AI search alone publishes the override and keeps the page out of search engines", async () => {
    expect(
      await page("public", async () => ({
        ...CHOSEN,
        searchEngines: false,
        aiSearch: true,
      })),
    ).toEqual({
      indexable: false,
      title: CHOSEN.title,
      description: CHOSEN.description,
    });
  });

  test("an override is not published before the member opts in", async () => {
    expect(await page("public", async () => ({ ...CHOSEN, searchEngines: false }))).toEqual({ indexable: false });
  });

  test("a page that is not public is never indexable, and its choices are not read", async () => {
    for (const visibility of ["signed-in", "owner-only"] as const) {
      const asked: string[] = [];
      expect(await page(visibility, async () => CHOSEN, asked)).toEqual({
        indexable: false,
      });
      expect(asked).toEqual([]);
    }
  });

  test("choices that cannot be read keep the page out of search and still show it", async () => {
    expect(
      await page("public", async () => {
        throw new Error("database down");
      }),
    ).toEqual({ indexable: false });
  });
});

describe("the owner's Preview as", () => {
  const FOLLOWERS = { kind: "text", text: "For followers" } as const;
  const PUBLIC = { kind: "text", text: "Public" } as const;
  const preview = async (visibility: "public" | "followers", as: string, viewer = DID) => {
    const app = internalApi(
      testDeps({
        publicProfiles: {
          read: async () => ({
            ok: true,
            profile: { did: DID, handle: "ada.example.com" },
            cards: visibility === "public" ? [PUBLIC] : [],
            visibility,
            style: DEFAULT_STYLE,
          }),
        },
        discoverability: noChoices,
        privatePages: {
          read: async (_did, keep) => ({
            ok: true,
            cards: keep({
              uri: "",
              rkey: "followers",
              visibility: "followers",
            })
              ? [FOLLOWERS]
              : [],
            listed: [],
          }),
        },
        sessions: {
          current: async () => ({ did: viewer, expiresAt: new Date() }) as never,
        },
        authorizer: { may: async () => "deny" },
      }),
    );
    const response = await app.handle(new Request(`http://backend/users/${DID}/profile?as=${as}`));
    return (await response.json()) as {
      cards: unknown[];
      restricted?: true;
      unpublished?: true;
    };
  };

  test("followers see the public cards and theirs; the public sees only the public ones", async () => {
    expect((await preview("public", "followers")).cards).toEqual([PUBLIC, FOLLOWERS]);
    expect((await preview("public", "public")).cards).toEqual([PUBLIC]);
    expect((await preview("public", "friends")).cards).toEqual([PUBLIC, FOLLOWERS]);
    expect((await preview("public", "chosen")).cards).toEqual([PUBLIC, FOLLOWERS]);
  });

  test("a page for followers also admits friends and close friends, but not the public", async () => {
    expect((await preview("followers", "friends")).cards).toEqual([FOLLOWERS]);
    expect((await preview("followers", "chosen")).cards).toEqual([FOLLOWERS]);
    expect(await preview("followers", "public")).toMatchObject({
      cards: [],
      restricted: true,
    });
    expect((await preview("followers", "followers")).cards).toEqual([FOLLOWERS]);
  });
});
