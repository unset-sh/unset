// A backend that cannot answer a mute is a message on the page, not a thrown 503 the form cannot show.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { AppError } from "#lib/errors/index.ts";
import { actions, load } from "./+page.server.ts";

const { consume, relate, setSafety, publicProfile, community, relationship, bookmarks } = vi.hoisted(() => ({
  consume: vi.fn(),
  relate: vi.fn(),
  setSafety: vi.fn(),
  publicProfile: vi.fn(),
  community: vi.fn(),
  relationship: vi.fn(),
  bookmarks: vi.fn(),
}));
vi.mock("#lib/server/runtime.ts", () => ({ config: {} }));
vi.mock("#lib/server/seo.ts", () => ({ publicPageSeo: () => ({}) }));
vi.mock("#lib/server/compose.ts", () => ({
  services: () => ({
    limiter: { consume },
    accounts: { relate, setSafety, publicProfile, community, relationship, bookmarks },
  }),
}));
vi.mock("$app/paths", () => ({
  resolve: (route: string, params: { actor: string }) =>
    route.replace("/(app)", "").replace("[actor=actor]", params.actor),
}));

const event = (fields: Record<string, string> = { on: "0" }) =>
  ({
    params: { actor: "a" },
    locals: { member: { token: "t" }, deadline: AbortSignal.timeout(5000) },
    cookies: {},
    request: new Request("https://unset.test/@a", {
      method: "POST",
      body: new URLSearchParams({ did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", ...fields }),
    }),
  }) as Parameters<NonNullable<typeof actions.mute>>[0];

test("an unavailable backend fails the mute with a message and its kind", async () => {
  setSafety.mockRejectedValue(new AppError("service.unavailable"));
  expect(await actions.mute?.(event())).toMatchObject({
    status: 503,
    data: { kind: "mute" },
  });
});

test("the friendship the page showed goes along when it is ended, and a changed one ends nothing", async () => {
  relate.mockResolvedValue({ ok: false, code: "graph.friendship_changed" });
  expect(await actions.friend?.(event({ friendship: "3lzy2ji4nxx2k" }))).toMatchObject({
    status: 409,
    data: { kind: "friend", error: expect.stringContaining("nothing was done") as unknown },
  });
  expect(relate).toHaveBeenCalledWith("t", expect.any(String), "friend", false, expect.anything(), "3lzy2ji4nxx2k");
  relate.mockClear();
  for (const friendship of ["", "x".repeat(136)])
    expect(await actions.friend?.(event({ friendship }))).toMatchObject({ status: 400 });
  expect(relate).not.toHaveBeenCalled();
});

test.each([
  ["to take back a request or end a friendship", {}],
  ["to bring a paused one back", { again: "confirm" }],
])("an old form %s that names no friendship ends nothing, and says to look again", async (_what, fields) => {
  expect(await actions.friend?.(event({ on: "0", ...fields }))).toMatchObject({
    status: 409,
    data: { kind: "friend", error: expect.stringContaining("nothing was done") as unknown },
  });
  expect(relate).not.toHaveBeenCalled();
  // An unfollow has no name to send.
  relate.mockResolvedValue({ ok: true, state: "none" });
  expect(await actions.follow?.(event())).toMatchObject({ kind: "follow", state: "none" });
});

test("a request comes back with the name its answer gave it", async () => {
  consume.mockResolvedValue({ ok: true });
  relate.mockResolvedValue({ ok: true, state: "pending", friendship: "mine:3lzy2ji4nxx2k" });
  expect(await actions.friend?.(event({ ask: "1" }))).toMatchObject({
    kind: "friend",
    state: "pending",
    friendship: "mine:3lzy2ji4nxx2k",
  });
});

test("asking the same person to be friends too often says how long to wait", async () => {
  consume.mockResolvedValue({ ok: false, retryAfterS: 40_000 });
  expect(await actions.friend?.(event({ ask: "1" }))).toMatchObject({
    status: 429,
    data: {
      kind: "friend",
      error: "You've sent this person as many requests as you can for now. You can send another in 12 hours.",
    },
  });
});

test("the page's load can be rerun alone by app:relations, after a follow or a friend request", async () => {
  publicProfile.mockResolvedValue({ ok: false, code: "http.not_found" });
  community.mockResolvedValue({ ok: false, code: "http.not_found" });
  const depends = vi.fn();
  const event = {
    params: { actor: "a" },
    setHeaders: vi.fn(),
    locals: {},
    depends,
  } as unknown as Parameters<typeof load>[0];
  await expect(load(event)).rejects.toBeDefined();
  expect(depends).toHaveBeenCalledWith("app:relations");
});

test("a community's handle goes to its community page, and no member or community is a 404", async () => {
  const visit = (actor: string) =>
    Promise.resolve(
      load({
        params: { actor },
        url: new URL(`https://unset.test/@${actor}`),
        setHeaders: vi.fn(),
        locals: { deadline: AbortSignal.timeout(5000) },
        depends: vi.fn(),
      } as unknown as Parameters<typeof load>[0]),
    ).catch((cause: unknown) => cause);
  publicProfile.mockResolvedValue({ ok: false, code: "http.not_found" });
  community.mockResolvedValue({
    ok: true,
    community: { did: "did:plc:cccccccccccccccccccccccc", handle: "riders.c.unset.test" },
  });
  expect(await visit("riders.c.unset.test")).toMatchObject({
    status: 302,
    location: "/communities/riders.c.unset.test",
  });
  community.mockResolvedValue({ ok: false, code: "http.not_found" });
  expect(await visit("nobody.example.com")).toMatchObject({ status: 404 });
  community.mockResolvedValue({ ok: false, code: "service.unavailable" });
  expect(await visit("riders.c.unset.test")).toMatchObject({ status: 503 });
});

describe("the viewer's bookmarks of someone's page", () => {
  const BEA = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
  const ADA = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
  const KEY = "3lzy2ji4nxx2k";
  const PAGE = `at://${BEA}/sh.unset.actor.page/self`;
  const CARD = `at://${BEA}/sh.unset.card/3lzy`;
  const shared = (audience: string) => `at:space/${BEA}/sh.unset.space.${audience}/self/${BEA}/sh.unset.card/3lzz`;
  const FRIENDS_CARD = shared("friends");
  type Shown = { bookmarks: Record<string, { saved: boolean; key: string }> | null; openedGone: boolean };
  const visit = (did: string | undefined, query = "") =>
    load({
      params: { actor: "bea.test" },
      url: new URL(`https://unset.test/@bea.test${query}`),
      setHeaders: vi.fn(),
      locals: {
        ...(did === undefined ? {} : { member: { did, token: "t" } }),
        deadline: AbortSignal.timeout(5000),
      },
      depends: vi.fn(),
    } as unknown as Parameters<typeof load>[0]) as Promise<Shown>;
  const page = (cards: readonly object[], more: object = {}) =>
    publicProfile.mockResolvedValue({
      ok: true,
      profile: { did: BEA, handle: "bea.test" },
      cards,
      search: { indexable: false },
      ...more,
    });
  const CARDS = [
    { kind: "text", text: "Hi", rkey: "3lzy" },
    { kind: "text", text: "Friends only", address: FRIENDS_CARD },
    { kind: "text", text: "Signed in" },
  ];
  const saved = (...subjects: string[]) =>
    bookmarks.mockResolvedValue({
      ok: true,
      bookmarks: subjects.map((subject) => ({ key: KEY, subject, records: [{ key: KEY, version: "v1" }] })),
    });

  beforeEach(() => {
    bookmarks.mockReset();
    relationship.mockResolvedValue({ ok: true, blocked: false, muted: false, follow: "none", friend: "none" });
    page(CARDS);
  });

  test("say for the page, a public card and one shared with them whether each is saved, with a key of its own", async () => {
    saved(FRIENDS_CARD);
    const { bookmarks: states } = await visit(ADA);
    expect(Object.entries(states ?? {}).map(([subject, state]) => [subject, state.saved])).toEqual([
      [PAGE, false],
      [CARD, false],
      [FRIENDS_CARD, true],
    ]);
    const keys = Object.values(states ?? {}).map(({ key }) => key);
    expect(new Set(keys).size).toBe(3);
    for (const key of keys) expect(key).toMatch(/^[2-7a-j][2-7a-z]{12}$/);
  });

  test("are not asked for on their own page, nor for a visitor, who learns nothing from an opened key", async () => {
    expect(await visit(BEA)).toMatchObject({ bookmarks: null, openedGone: false });
    expect(await visit(undefined, `?bookmark=${KEY}`)).toMatchObject({ bookmarks: null, openedGone: false });
    expect(bookmarks).not.toHaveBeenCalled();
  });

  test.each([
    ["a public card that is there", CARD, CARDS, false],
    ["a shared card they may still see", FRIENDS_CARD, CARDS, false],
    ["a deleted card", CARD, [], true],
    ["a card no longer shared with them", FRIENDS_CARD, CARDS.slice(0, 1), true],
    [
      "a card moved to other people",
      FRIENDS_CARD,
      [{ kind: "text", text: "Moved", address: shared("followers") }],
      true,
    ],
    ["a shared card that is public now", FRIENDS_CARD, [{ kind: "text", text: "Open", rkey: "3lzz" }], true],
  ])("opening %s says so only when it is not on the page they see", async (_what, subject, cards, gone) => {
    saved(subject);
    page(cards);
    expect((await visit(ADA, `?bookmark=${KEY}`)).openedGone).toBe(gone);
  });

  test("a saved card that is not on the page they see gives its address to nothing there", async () => {
    saved(FRIENDS_CARD, CARD);
    page(CARDS.slice(0, 1));
    for (const query of ["", `?bookmark=${KEY}`]) {
      const shown = await visit(ADA, query);
      expect(Object.keys(shown.bookmarks ?? {})).toEqual([PAGE, CARD]);
      expect(JSON.stringify(shown)).not.toContain("at:space/");
    }
  });

  test("opening a shared page asks whether it is still shared the same way", async () => {
    const address = `at:space/${BEA}/sh.unset.space.friends/self/${BEA}/sh.unset.actor.page/self`;
    saved(address);
    page([], { address });
    expect((await visit(ADA, `?bookmark=${KEY}`)).openedGone).toBe(false);
    page([], { restricted: true });
    expect((await visit(ADA, `?bookmark=${KEY}`)).openedGone).toBe(true);
  });

  test("a shared page's button is for its address in the space, not for the public one", async () => {
    const address = `at:space/${BEA}/sh.unset.space.friends/self/${BEA}/sh.unset.actor.page/self`;
    saved(address);
    page([], { address });
    const read = await visit(ADA);
    expect(read.bookmarks).toEqual({ [address]: expect.objectContaining({ saved: true }) as unknown });
    expect(read).toMatchObject({ pageAddress: address });
    saved(PAGE);
    expect((await visit(ADA)).bookmarks?.[address]).toMatchObject({ saved: false });
  });

  test("opening one while their bookmarks cannot be read says that, not that it is gone", async () => {
    bookmarks.mockResolvedValue({ ok: false, code: "bookmarks.unavailable" });
    expect(await visit(ADA, `?bookmark=${KEY}`)).toMatchObject({ openedUnread: true, openedGone: false });
    saved(CARD);
    expect(await visit(ADA, `?bookmark=${KEY}`)).toMatchObject({ openedUnread: false, openedGone: false });
  });

  test("opening a key that is not theirs, or a card of someone they blocked, finds nothing", async () => {
    saved(CARD);
    expect((await visit(ADA, "?bookmark=3lzy2ji4nxx2z")).openedGone).toBe(true);
    relationship.mockResolvedValue({ ok: true, blocked: true, muted: false, follow: "none", friend: "none" });
    expect((await visit(ADA, `?bookmark=${KEY}`)).openedGone).toBe(true);
  });
});

test("Load answers a visitor with the item's address, so the page it draws loads that item", async () => {
  const load = (body: Record<string, string>) =>
    actions.outside?.({
      locals: { deadline: AbortSignal.timeout(5000) },
      cookies: {},
      request: new Request("https://unset.test/@a?/outside", { method: "POST", body: new URLSearchParams(body) }),
    } as unknown as Parameters<NonNullable<typeof actions.outside>>[0]);
  expect(await load({ address: "https://youtu.be/dQw4w9WgXcQ" })).toEqual({
    kind: "outside",
    outside: "https://youtu.be/dQw4w9WgXcQ",
  });
  expect(await load({})).toMatchObject({ status: 400 });
  expect(await load({ address: "javascript:alert(1)" })).toMatchObject({ status: 400 });
  expect(await load({ address: `https://youtu.be/${"a".repeat(3000)}` })).toMatchObject({ status: 400 });
});
