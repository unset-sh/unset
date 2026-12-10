// A backend that cannot answer a mute is a message on the page, not a thrown 503 the form cannot show.
import { expect, test, vi } from "vitest";
import { AppError } from "#lib/errors/index.ts";
import { actions, load } from "./+page.server.ts";

const { setSafety, publicProfile, community, relationship, bookmarks } = vi.hoisted(() => ({
  setSafety: vi.fn(),
  publicProfile: vi.fn(),
  community: vi.fn(),
  relationship: vi.fn(),
  bookmarks: vi.fn(),
}));
vi.mock("#lib/server/runtime.ts", () => ({ config: {} }));
vi.mock("#lib/server/seo.ts", () => ({ publicPageSeo: () => ({}) }));
vi.mock("#lib/server/compose.ts", () => ({
  services: () => ({ accounts: { setSafety, publicProfile, community, relationship, bookmarks } }),
}));
vi.mock("$app/paths", () => ({
  resolve: (route: string, params: { actor: string }) =>
    route.replace("/(app)", "").replace("[actor=actor]", params.actor),
}));

const event = () =>
  ({
    locals: { member: { token: "t" }, deadline: AbortSignal.timeout(5000) },
    cookies: {},
    request: new Request("https://unset.test/@a", {
      method: "POST",
      body: new URLSearchParams({
        did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa",
        on: "0",
      }),
    }),
  }) as Parameters<NonNullable<typeof actions.mute>>[0];

test("an unavailable backend fails the mute with a message and its kind", async () => {
  setSafety.mockRejectedValue(new AppError("service.unavailable"));
  expect(await actions.mute?.(event())).toMatchObject({
    status: 503,
    data: { kind: "mute" },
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

test("a member sees which of the page's public cards they saved; on their own page nothing is read", async () => {
  const BEA = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
  publicProfile.mockResolvedValue({
    ok: true,
    profile: { did: BEA, handle: "bea.test" },
    cards: [
      { kind: "text", text: "Hi", rkey: "3lzy" },
      { kind: "text", text: "Friends only" },
    ],
    search: { indexable: false },
  });
  relationship.mockResolvedValue({ ok: false });
  bookmarks.mockImplementation(async (_token: string, query: { owner?: string }) =>
    query.owner === undefined
      ? { ok: true, bookmarks: [] }
      : { ok: true, bookmarks: [{ rkey: "3lzy", key: "k".repeat(32) }] },
  );
  const visit = (did: string) =>
    load({
      params: { actor: "bea.test" },
      url: new URL("https://unset.test/@bea.test"),
      setHeaders: vi.fn(),
      locals: { member: { did, token: "t" }, deadline: AbortSignal.timeout(5000) },
      depends: vi.fn(),
    } as unknown as Parameters<typeof load>[0]) as Promise<{ cardBookmarks: unknown; bookmark: unknown }>;
  expect(await visit("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa")).toMatchObject({
    bookmark: "",
    cardBookmarks: { "3lzy": "k".repeat(32) },
  });
  bookmarks.mockClear();
  expect(await visit(BEA)).toMatchObject({ bookmark: null, cardBookmarks: null });
  expect(bookmarks).not.toHaveBeenCalled();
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
