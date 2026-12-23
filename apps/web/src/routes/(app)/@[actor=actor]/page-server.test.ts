import { beforeEach, expect, test, vi } from "vitest";
import { load } from "./+page.server.ts";

const accounts = vi.hoisted(() => ({
  publicProfile: vi.fn(),
  relationship: vi.fn(),
  preferences: vi.fn(),
}));
vi.mock("#lib/server/compose.ts", () => ({ services: () => ({ accounts }) }));
vi.mock("#lib/server/bookmarks.ts", () => ({
  bookmarkAction: vi.fn(),
  bookmarkOf: vi.fn(() => Promise.resolve(null)),
  cardBookmarksOf: vi.fn(() => Promise.resolve(null)),
}));
vi.mock("#lib/server/runtime.ts", () => ({ config: { publicOrigin: "https://unset.test" } }));
vi.mock("#lib/server/seo.ts", () => ({ publicPageSeo: () => ({}) }));

const OWNER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const VIEWER = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", token: "t" };
const LABELLED = { kind: "pictures", images: [], labels: ["nudity"] };
const CHOICES = { nudity: "show", sexual: "blur", porn: "hide", graphicMedia: "blur" } as const;

const visit = (member?: typeof VIEWER, deadline = AbortSignal.timeout(5000)) =>
  load({
    params: { actor: "owner.unset.test" },
    url: new URL("https://unset.test/@owner.unset.test"),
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
  accounts.relationship.mockResolvedValue({ ok: false });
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

test("a viewer whose preferences cannot be read gets every label blurred", async () => {
  accounts.preferences.mockRejectedValue(new Error("unavailable"));
  const data = await visit(VIEWER);
  expect(data.sensitivePictures).toEqual({ nudity: "blur", sexual: "blur", porn: "blur", graphicMedia: "blur" });
});

test("a page is shown without the viewer's follow and choices when nothing answers about them in time", async () => {
  const bookmarks = await import("#lib/server/bookmarks.ts");
  const untilGivenUp = (signal: AbortSignal) =>
    new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new Error("gave up"))));
  accounts.relationship.mockImplementation((_token, _did, signal: AbortSignal) => untilGivenUp(signal));
  accounts.preferences.mockImplementation((_token, signal: AbortSignal) => untilGivenUp(signal));
  vi.mocked(bookmarks.bookmarkOf).mockImplementationOnce((_member, _subject, signal) =>
    untilGivenUp(signal).catch(() => null),
  );
  const inTime = AbortSignal.timeout.bind(AbortSignal);
  const hurried = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => inTime(ms / 100));
  try {
    const deadline = inTime(4_000);
    const page = await visit(VIEWER, deadline);
    expect(page).toMatchObject({ cards: [LABELLED], relations: null, bookmark: null });
    expect(deadline.aborted).toBe(false);
  } finally {
    hurried.mockRestore();
  }
});
