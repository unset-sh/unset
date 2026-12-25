import { beforeEach, expect, test, vi } from "vitest";
import { load } from "./+page.server.ts";

const accounts = vi.hoisted(() => ({
  publicProfile: vi.fn(),
  relationship: vi.fn(),
  preferences: vi.fn(),
  profile: vi.fn(),
  community: vi.fn(),
}));
vi.mock("#lib/server/compose.ts", () => ({ services: () => ({ accounts }) }));
vi.mock("#lib/server/bookmarks.ts", () => ({
  bookmarkAction: vi.fn(),
  pageBookmarksOf: vi.fn(() => Promise.resolve(null)),
}));
vi.mock("#lib/server/runtime.ts", () => ({ config: { publicOrigin: "https://unset.test" } }));
vi.mock("#lib/server/seo.ts", () => ({ publicPageSeo: () => ({}) }));

const OWNER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const VIEWER = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", token: "t" };
const LABELLED = { kind: "pictures", images: [], labels: ["nudity"] };
const CHOICES = { nudity: "show", sexual: "blur", porn: "hide", graphicMedia: "blur" } as const;

const visit = (member?: typeof VIEWER, deadline = AbortSignal.timeout(5000), query = "") =>
  load({
    params: { actor: "owner.unset.test" },
    url: new URL(`https://unset.test/@owner.unset.test${query}`),
    locals: { deadline, member },
    setHeaders: () => undefined,
    depends: () => undefined,
  } as never) as Promise<Record<string, unknown>>;

beforeEach(() => {
  for (const mock of Object.values(accounts)) mock.mockReset();
  accounts.publicProfile.mockResolvedValue({
    ok: true,
    profile: { did: OWNER, handle: "owner.unset.test" },
    cards: [LABELLED],
    style: undefined,
    search: { indexable: false },
  });
  accounts.relationship.mockResolvedValue({ ok: true, follow: "none", friend: "none", blocked: false, muted: false });
  accounts.preferences.mockResolvedValue({
    ok: true,
    preferences: { externalContent: "always", sensitivePictures: CHOICES },
  });
});

test("a signed-in viewer's sensitive-picture choices reach a page with a labelled card", async () => {
  const data = await visit(VIEWER);
  expect(data.sensitivePictures).toEqual(CHOICES);
  expect(data.cards).toEqual([LABELLED]);
  expect(accounts.preferences).toHaveBeenCalledWith("t", expect.anything());
});

test("a visitor gets every label blurred, and no preferences are read", async () => {
  const data = await visit();
  expect(data.sensitivePictures).toEqual({ nudity: "blur", sexual: "blur", porn: "blur", graphicMedia: "blur" });
  expect(accounts.preferences).not.toHaveBeenCalled();
});

test("a viewer whose preferences cannot be read gets every label hidden and players as links", async () => {
  const unread = {
    externalContent: null,
    sensitivePictures: { nudity: "hide", sexual: "hide", porn: "hide", graphicMedia: "hide" },
  };
  accounts.preferences.mockRejectedValue(new Error("unavailable"));
  expect(await visit(VIEWER)).toMatchObject(unread);
  accounts.preferences.mockResolvedValue({ ok: false, code: "service.unavailable" });
  expect(await visit(VIEWER)).toMatchObject(unread);
});

test("a page is shown without its cards and the viewer's choices when nothing answers about them in time", async () => {
  const bookmarks = await import("#lib/server/bookmarks.ts");
  const untilGivenUp = (signal: AbortSignal) =>
    new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new Error("gave up"))));
  accounts.relationship.mockImplementation((_token, _did, signal: AbortSignal) => untilGivenUp(signal));
  accounts.preferences.mockImplementation((_token, signal: AbortSignal) => untilGivenUp(signal));
  vi.mocked(bookmarks.pageBookmarksOf).mockImplementationOnce((_member, _owner, _subjects, _key, signal) =>
    untilGivenUp(signal).catch(() => null),
  );
  const inTime = AbortSignal.timeout.bind(AbortSignal);
  const hurried = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => inTime(ms / 100));
  try {
    const deadline = inTime(4_000);
    const page = await visit(VIEWER, deadline);
    expect(page).toMatchObject({ cards: [], relations: null, relationsUnread: true, bookmarks: null });
    expect(deadline.aborted).toBe(false);
  } finally {
    hurried.mockRestore();
  }
});

test("a viewer whose blocks cannot be read is sent no card, as they may have blocked its owner", async () => {
  accounts.relationship.mockResolvedValue({ ok: false, code: "graph.unavailable" });
  expect(await visit(VIEWER)).toMatchObject({ cards: [], relations: null, relationsUnread: true, openedGone: false });
  accounts.relationship.mockRejectedValue(new Error("unavailable"));
  expect(await visit(VIEWER)).toMatchObject({ cards: [], relationsUnread: true });
});

test("a viewer who blocked the owner is sent no card either", async () => {
  accounts.relationship.mockResolvedValue({ ok: true, follow: "none", friend: "none", blocked: true, muted: false });
  expect(await visit(VIEWER)).toMatchObject({ cards: [], relationsUnread: false });
});

test("a visitor and the owner have no relationship to read, and see the cards", async () => {
  for (const member of [undefined, { did: OWNER, token: "t" }])
    expect(await visit(member)).toMatchObject({ cards: [LABELLED], relations: null, relationsUnread: false });
  expect(accounts.relationship).not.toHaveBeenCalled();
});

test.each([
  ["whose blocks cannot be read", { ok: false, code: "graph.unavailable" }, false],
  ["who blocked the owner", { ok: true, follow: "none", friend: "none", blocked: true, muted: false }, true],
])("a viewer %s is sent nothing of the cards, wherever it would stand", async (_who, relationship, gone) => {
  const bookmarks = await import("#lib/server/bookmarks.ts");
  const space = `at:space/${OWNER}/sh.unset.space.friends/self/${OWNER}`;
  const [open, closed] = ["3kopencardkey", "3kclosedcardkey"];
  const page = `${space}/sh.unset.actor.page/self`;
  accounts.publicProfile.mockResolvedValue({
    ok: true,
    profile: { did: OWNER, handle: "owner.unset.test" },
    cards: [
      { ...LABELLED, rkey: open, uri: `at://${OWNER}/sh.unset.card/${open}` },
      { ...LABELLED, rkey: closed, address: `${space}/sh.unset.card/${closed}` },
    ],
    style: undefined,
    search: { indexable: false },
    address: page,
  });
  accounts.relationship.mockResolvedValue(relationship);
  vi.mocked(bookmarks.pageBookmarksOf).mockImplementationOnce(async (_member, _owner, subjects) => ({
    states: Object.fromEntries(subjects.map((subject) => [subject, { saved: true, key: "k", records: [] }])),
    opened: page,
  }));
  const data = await visit(VIEWER, undefined, "?bookmark=3kmine");
  const sent = JSON.stringify(data);
  for (const word of [open, closed, "at:space/", "sh.unset.card", 'nudity":"show']) expect(sent).not.toContain(word);
  expect(data).toMatchObject({ cards: [], bookmarks: null, openedGone: gone, openedUnread: false });
});

test("a member without a profile is led from their own address to setup, and nobody else is", async () => {
  accounts.publicProfile.mockResolvedValue({ ok: false, code: "http.not_found" });
  accounts.community.mockResolvedValue({ ok: false, code: "http.not_found" });
  const own = { did: VIEWER.did, handle: "owner.unset.test", cid: "" };
  accounts.profile.mockResolvedValue({ ok: true, profile: own });
  await expect(visit(VIEWER)).rejects.toMatchObject({ status: 303, location: "/setup" });
  await expect(visit()).rejects.toMatchObject({ status: 404 });
  accounts.profile.mockResolvedValue({ ok: true, profile: { ...own, handle: "viewer.unset.test" } });
  await expect(visit(VIEWER)).rejects.toMatchObject({ status: 404 });
  // With a profile, or while it cannot be read, setup is not what is missing.
  accounts.profile.mockResolvedValue({ ok: true, profile: { ...own, cid: "bafy" } });
  await expect(visit(VIEWER)).rejects.toMatchObject({ status: 404 });
  accounts.profile.mockRejectedValue(new Error("unavailable"));
  await expect(visit(VIEWER)).rejects.toMatchObject({ status: 404 });
});
