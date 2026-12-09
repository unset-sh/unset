import { isHttpError, isRedirect } from "@sveltejs/kit";
import { beforeEach, expect, test, vi } from "vitest";
import { actions, load } from "./+page.server.ts";

type Action = NonNullable<(typeof actions)[string]>;
const join = actions.join as Action;
const leave = actions.leave as Action;
const bookmark = actions.bookmark as Action;

const accounts = vi.hoisted(() => ({
  community: vi.fn(),
  communityStanding: vi.fn(),
  communityMembers: vi.fn(),
  leaveCommunity: vi.fn(),
  bookmarks: vi.fn(),
  addBookmark: vi.fn(),
  removeBookmark: vi.fn(),
}));
vi.mock("#lib/server/compose.ts", () => ({ services: () => ({ accounts }) }));
const paths = vi.hoisted(() => ({
  resolve: vi.fn((route: string, params: { actor: string }) =>
    route.replace("/(app)", "").replace("[actor=actor]", params.actor),
  ),
}));
vi.mock("$app/paths", () => paths);

const GROUP = {
  did: "did:plc:cccccccccccccccccccccccc",
  handle: "riders.c.unset.test",
};
const MEMBER = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", token: "t" };
const event = (actor: string, member?: typeof MEMBER) =>
  ({
    params: { actor },
    url: new URL(`https://unset.test/communities/${actor}`),
    locals: { deadline: AbortSignal.timeout(5000), member },
    setHeaders: () => undefined,
    cookies: { delete: () => undefined, set: () => undefined },
  }) as never;
const visit = (actor: string, member?: typeof MEMBER) =>
  Promise.resolve(load(event(actor, member))).catch((cause: unknown) => cause);

beforeEach(() => {
  for (const mock of Object.values(accounts)) mock.mockReset();
  accounts.community.mockResolvedValue({
    ok: true,
    community: { ...GROUP, about: { displayName: "Riders" } },
  });
  accounts.bookmarks.mockResolvedValue({ ok: true, bookmarks: [] });
});

test("a visitor sees the community at its handle and nothing of standing", async () => {
  expect(await visit("riders.c.unset.test")).toEqual({
    community: { ...GROUP, about: { displayName: "Riders" } },
    standing: null,
    members: null,
    problem: null,
    bookmark: null,
  });
  expect(accounts.communityStanding).not.toHaveBeenCalled();
  expect(accounts.bookmarks).not.toHaveBeenCalled();
});

test("a member in it sees where they stand and who else is in it", async () => {
  const standing = {
    status: "member",
    joinPolicy: "open",
    memberCount: 2,
    admits: true,
  };
  accounts.communityStanding.mockResolvedValue({ ok: true, standing });
  accounts.communityMembers.mockResolvedValue({
    ok: true,
    members: [{ did: MEMBER.did, roles: ["admin"] }],
  });
  expect(await visit("riders.c.unset.test", MEMBER)).toMatchObject({
    standing,
    members: [{ did: MEMBER.did, roles: ["admin"] }],
  });
  expect(accounts.communityStanding).toHaveBeenCalledWith("t", GROUP.did, "read", expect.anything());
});

test("someone not in it is not shown the members, and an old sign-in is told to sign in again", async () => {
  accounts.communityStanding.mockResolvedValue({
    ok: true,
    standing: { status: "none", admits: false },
  });
  expect(await visit("riders.c.unset.test", MEMBER)).toMatchObject({
    members: null,
  });
  expect(accounts.communityMembers).not.toHaveBeenCalled();
  accounts.communityStanding.mockResolvedValue({
    ok: false,
    code: "community.renew_sign_in",
  });
  expect(await visit("riders.c.unset.test", MEMBER)).toMatchObject({
    standing: null,
    problem: expect.stringContaining("Sign in again"),
  });
});

test("joining and leaving go to the API as the member, and a refusal shows on the page", async () => {
  accounts.communityStanding.mockResolvedValue({
    ok: true,
    standing: { status: "member", admits: false },
  });
  expect(await join(event("riders.c.unset.test", MEMBER))).toEqual({
    changed: "join",
  });
  expect(accounts.communityStanding).toHaveBeenCalledWith("t", "riders.c.unset.test", "join", expect.anything());
  accounts.leaveCommunity.mockResolvedValue({
    ok: false,
    code: "community.last_admin",
  });
  expect(await leave(event("riders.c.unset.test", MEMBER))).toMatchObject({
    status: 409,
    data: { error: expect.stringContaining("only admin") },
  });
});

test("a member sees whether they bookmarked it, and its bookmark form saves or removes it", async () => {
  const page = `at://${GROUP.did}/sh.unset.actor.page/self`;
  accounts.communityStanding.mockResolvedValue({ ok: true, standing: { status: "none", admits: false } });
  accounts.bookmarks.mockResolvedValue({ ok: true, bookmarks: [{ key: "k".repeat(32) }] });
  expect(await visit("riders.c.unset.test", MEMBER)).toMatchObject({ bookmark: "k".repeat(32) });
  expect(accounts.bookmarks).toHaveBeenCalledWith("t", { subject: page }, expect.anything());
  accounts.bookmarks.mockRejectedValue(new Error("down"));
  expect(await visit("riders.c.unset.test", MEMBER)).toMatchObject({ bookmark: null });

  const post = (fields: Record<string, string>) =>
    ({
      ...(event("riders.c.unset.test", MEMBER) as object),
      request: new Request("https://unset.test/x", { method: "POST", body: new URLSearchParams(fields) }),
    }) as never;
  accounts.addBookmark.mockResolvedValue({ ok: true, key: "a".repeat(32) });
  expect(await bookmark(post({ subject: page }))).toEqual({ kind: "bookmark", bookmarked: "a".repeat(32) });
  expect(accounts.addBookmark).toHaveBeenCalledWith("t", page, expect.anything());
  accounts.removeBookmark.mockResolvedValue({ ok: true });
  expect(await bookmark(post({ subject: page, key: "a".repeat(32) }))).toEqual({ kind: "bookmark", bookmarked: "" });
  expect(accounts.removeBookmark).toHaveBeenCalledWith("t", "a".repeat(32), expect.anything());
  accounts.addBookmark.mockResolvedValue({ ok: false, code: "bookmarks.full" });
  expect(await bookmark(post({ subject: page }))).toMatchObject({
    status: 409,
    data: { kind: "bookmark", error: expect.stringContaining("as many bookmarks") },
  });
  expect(await bookmark(post({ subject: "nope" }))).toMatchObject({ status: 400 });
});

test("a relative path from resolve, as SSR answers it, still matches the page's own address", async () => {
  paths.resolve.mockReturnValueOnce("../communities/riders.c.unset.test");
  expect(await visit("riders.c.unset.test")).toMatchObject({ community: { did: GROUP.did } });
});

test("a visitor's form goes to sign-in", async () => {
  const sent = await Promise.resolve(join(event("riders.c.unset.test"))).catch((cause: unknown) => cause);
  expect(isRedirect(sent) && sent.location).toContain("/login");
});

test("its DID moves to its handle", async () => {
  accounts.community.mockResolvedValue({ ok: true, community: GROUP });
  expect(await visit(GROUP.did)).toMatchObject({
    status: 301,
    location: "/communities/riders.c.unset.test",
  });
});

test("no such community is a 404, and a host that can't answer a 503", async () => {
  accounts.community.mockResolvedValue({ ok: false, code: "http.not_found" });
  const missing = await visit("nobody.c.unset.test");
  expect(isHttpError(missing) && missing.status).toBe(404);
  accounts.community.mockResolvedValue({
    ok: false,
    code: "service.unavailable",
  });
  const down = await visit("riders.c.unset.test");
  expect(isHttpError(down) && down.status).toBe(503);
  expect(isRedirect(down)).toBe(false);
});
