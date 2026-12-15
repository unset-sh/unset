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

const visit = (member?: typeof VIEWER) =>
  load({
    params: { actor: "owner.unset.test" },
    url: new URL("https://unset.test/@owner.unset.test"),
    locals: { deadline: AbortSignal.timeout(5000), member },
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
