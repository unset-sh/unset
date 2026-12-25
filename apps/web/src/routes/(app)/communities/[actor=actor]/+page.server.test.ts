import { isHttpError, isRedirect } from "@sveltejs/kit";
import { beforeEach, expect, test, vi } from "vitest";
import { actions, load } from "./+page.server.ts";

const { join, leave, bookmark, save } = actions;

const accounts = vi.hoisted(() => ({
  community: vi.fn(),
  communityStanding: vi.fn(),
  communityMembers: vi.fn(),
  communityActivity: vi.fn(),
  leaveCommunity: vi.fn(),
  answerJoinRequest: vi.fn(),
  bookmarks: vi.fn(),
  addBookmark: vi.fn(),
  removeBookmark: vi.fn(),
  communityTab: vi.fn(),
  communityTabCards: vi.fn(),
  saveCommunityTab: vi.fn(),
  preferences: vi.fn(),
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
const event = (actor: string, member?: typeof MEMBER, search = "") =>
  ({
    params: { actor },
    url: new URL(`https://unset.test/communities/${actor}${search}`),
    locals: { deadline: AbortSignal.timeout(5000), member },
    setHeaders: () => undefined,
    cookies: { delete: () => undefined, set: () => undefined },
  }) as never;
const visit = (actor: string, member?: typeof MEMBER, search = "") =>
  Promise.resolve(load(event(actor, member, search))).catch((cause: unknown) => cause);
const WELCOME = { kind: "text", text: "Welcome." };

beforeEach(() => {
  for (const mock of Object.values(accounts)) mock.mockReset();
  accounts.community.mockResolvedValue({
    ok: true,
    community: { ...GROUP, about: { displayName: "Riders" } },
  });
  accounts.bookmarks.mockResolvedValue({ ok: true, bookmarks: [] });
  accounts.communityTab.mockResolvedValue({ ok: true, cards: [WELCOME] });
});

test("a visitor sees the community at its handle, its Public tab and nothing of standing", async () => {
  expect(await visit("riders.c.unset.test")).toEqual({
    community: { ...GROUP, about: { displayName: "Riders" } },
    self: null,
    tab: "public",
    cards: [WELCOME],
    tabProblem: null,
    standing: null,
    activity: null,
    activityProblem: false,
    members: null,
    membersNext: null,
    membersEarlier: false,
    editing: null,
    editsOther: false,
    editProblem: null,
    problem: null,
    signInAgain: false,
    bookmark: null,
    externalContent: "click",
    sensitivePictures: { nudity: "blur", sexual: "blur", porn: "blur", graphicMedia: "blur" },
  });
  expect(accounts.communityStanding).not.toHaveBeenCalled();
  expect(accounts.preferences).not.toHaveBeenCalled();
  expect(accounts.communityTab).toHaveBeenCalledWith(GROUP.did, { tab: "public" }, expect.anything());
  expect(accounts.bookmarks).not.toHaveBeenCalled();
});

test("the Members tab is read as a member, and not read at all for anyone else", async () => {
  accounts.communityStanding.mockResolvedValue({
    ok: true,
    standing: { status: "member", tabs: ["public", "members"], admits: false },
  });
  accounts.communityMembers.mockResolvedValue({ ok: true, members: [] });
  expect(await visit("riders.c.unset.test", MEMBER, "?tab=members")).toMatchObject({
    tab: "members",
    cards: [WELCOME],
  });
  expect(accounts.communityTab).toHaveBeenCalledWith(GROUP.did, { tab: "members", token: "t" }, expect.anything());
  accounts.communityTab.mockClear();
  accounts.communityStanding.mockResolvedValue({
    ok: true,
    standing: { status: "none", tabs: ["public"], admits: false },
  });
  expect(await visit("riders.c.unset.test", MEMBER, "?tab=members")).toMatchObject({ tab: "members", cards: null });
  expect(await visit("riders.c.unset.test", undefined, "?tab=members")).toMatchObject({ cards: null });
  expect(accounts.communityTab).not.toHaveBeenCalled();
});

test("an admin reads the Admins tab as a member; a plain member's ?tab=admins falls back to Public", async () => {
  accounts.communityStanding.mockResolvedValue({
    ok: true,
    standing: { status: "member", tabs: ["public", "members", "admins"], admits: true },
  });
  accounts.communityMembers.mockResolvedValue({ ok: true, members: [] });
  expect(await visit("riders.c.unset.test", MEMBER, "?tab=admins")).toMatchObject({ tab: "admins", cards: [WELCOME] });
  expect(accounts.communityTab).toHaveBeenCalledWith(GROUP.did, { tab: "admins", token: "t" }, expect.anything());
  accounts.communityTab.mockClear();
  accounts.communityStanding.mockResolvedValue({
    ok: true,
    standing: { status: "member", tabs: ["public", "members"], admits: false },
  });
  expect(await visit("riders.c.unset.test", MEMBER, "?tab=admins")).toMatchObject({ tab: "public" });
  expect(accounts.communityTab).toHaveBeenCalledWith(GROUP.did, { tab: "public" }, expect.anything());
});

test("?tab=admins falls back to Public when where the member stands could not be read", async () => {
  accounts.communityStanding.mockResolvedValue({ ok: false, code: "service.unavailable" });
  expect(await visit("riders.c.unset.test", MEMBER, "?tab=admins")).toMatchObject({ tab: "public" });
  expect(accounts.communityTab).toHaveBeenCalledWith(GROUP.did, { tab: "public" }, expect.anything());
  expect(accounts.communityTab).not.toHaveBeenCalledWith(
    GROUP.did,
    expect.objectContaining({ tab: "admins" }),
    expect.anything(),
  );
});

test("a tab the host can't read shows a problem, not an error page", async () => {
  accounts.communityTab.mockResolvedValue({ ok: false, code: "community.unreachable" });
  expect(await visit("riders.c.unset.test")).toMatchObject({ cards: null, signInAgain: false });
  expect(await visit("riders.c.unset.test")).toMatchObject({ tabProblem: expect.any(String) as unknown });
});

test("a member whose sign-in cannot ask for the Members tab is asked to sign in again", async () => {
  accounts.communityStanding.mockResolvedValue({
    ok: true,
    standing: { status: "member", tabs: ["public", "members"], admits: false },
  });
  accounts.communityMembers.mockResolvedValue({ ok: true, members: [] });
  accounts.communityTab.mockResolvedValue({ ok: false, code: "community.tab_sign_in_again" });
  expect(await visit("riders.c.unset.test", MEMBER, "?tab=members")).toMatchObject({ cards: null, signInAgain: true });
});

test("a member in it sees where they stand and who else is in it", async () => {
  const standing = {
    status: "member",
    joinPolicy: "open",
    memberCount: 2,
    tabs: ["public", "members", "admins"],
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

test("a community of more than a hundred is listed a page at a time, and says where the next one starts", async () => {
  const standing = { status: "member", tabs: ["public", "members", "admins"], admits: true, moreRequests: true };
  accounts.communityStanding.mockResolvedValue({ ok: true, standing });
  accounts.communityMembers.mockResolvedValue({ ok: true, members: [], cursor: "next" });
  expect(await visit("riders.c.unset.test", MEMBER)).toMatchObject({
    standing: { moreRequests: true },
    membersNext: "next",
    membersEarlier: false,
  });
  accounts.communityMembers.mockResolvedValue({ ok: true, members: [] });
  expect(await visit("riders.c.unset.test", MEMBER, "?members=next")).toMatchObject({
    membersNext: null,
    membersEarlier: true,
  });
  expect(accounts.communityMembers).toHaveBeenLastCalledWith("t", GROUP.did, "next", expect.anything());
});

test("a member's Activity tab reads the community's activity at the cursor given; others never ask for it", async () => {
  accounts.communityStanding.mockResolvedValue({
    ok: true,
    standing: { status: "member", tabs: ["public", "members"], admits: false },
  });
  accounts.communityMembers.mockResolvedValue({ ok: true, members: [] });
  const entries = [{ kind: "joined", did: MEMBER.did, at: "2026-12-01T00:00:00.000Z" }];
  accounts.communityActivity.mockResolvedValue({ ok: true, entries, cursor: "next", limited: true });
  expect(await visit("riders.c.unset.test", MEMBER, "?tab=activity&cursor=c1")).toMatchObject({
    tab: "activity",
    activity: { entries, cursor: "next", limited: true },
    cards: null,
  });
  expect(accounts.communityActivity).toHaveBeenCalledWith("t", GROUP.did, "c1", expect.anything());
  expect(accounts.communityTab).not.toHaveBeenCalled();
  accounts.communityActivity.mockResolvedValue({ ok: false, code: "community.unreachable" });
  expect(await visit("riders.c.unset.test", MEMBER, "?tab=activity")).toMatchObject({
    activity: null,
    activityProblem: true,
  });
  accounts.communityActivity.mockClear();
  accounts.communityStanding.mockResolvedValue({
    ok: true,
    standing: { status: "none", tabs: ["public"], admits: false },
  });
  expect(await visit("riders.c.unset.test", MEMBER, "?tab=activity")).toMatchObject({ activity: null });
  expect(accounts.communityActivity).not.toHaveBeenCalled();
});

test("the Activity tab asks for no choices about cards, and the next tab with cards does", async () => {
  accounts.communityStanding.mockResolvedValue({
    ok: true,
    standing: { status: "member", tabs: ["public", "members"], admits: false },
  });
  accounts.communityMembers.mockResolvedValue({ ok: true, members: [] });
  accounts.communityActivity.mockResolvedValue({ ok: true, entries: [] });
  const chosen = {
    externalContent: "always",
    sensitivePictures: { nudity: "hide", sexual: "hide", porn: "hide", graphicMedia: "show" },
  };
  accounts.preferences.mockResolvedValue({ ok: true, preferences: chosen });
  expect(await visit("riders.c.unset.test", MEMBER, "?tab=activity")).toMatchObject({ externalContent: "click" });
  expect(accounts.preferences).not.toHaveBeenCalled();
  expect(await visit("riders.c.unset.test", MEMBER, "?tab=members")).toMatchObject(chosen);
});

test("someone not in it is not shown the members, and an old sign-in is told to sign in again", async () => {
  accounts.communityStanding.mockResolvedValue({
    ok: true,
    standing: { status: "none", tabs: ["public"], admits: false },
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
    problem: expect.stringContaining("Sign in again") as unknown,
  });
});

test("joining and leaving go to the API as the member, and a refusal shows on the page", async () => {
  accounts.communityStanding.mockResolvedValue({
    ok: true,
    standing: { status: "member", tabs: ["public", "members"], admits: false },
  });
  const opened = `?community=${GROUP.did}`;
  expect(await join(event("riders.c.unset.test", MEMBER, opened))).toEqual({
    changed: "join",
  });
  expect(accounts.communityStanding).toHaveBeenCalledWith("t", GROUP.did, "join", expect.anything());
  accounts.leaveCommunity.mockResolvedValue({
    ok: false,
    code: "community.last_admin",
  });
  expect(await leave(event("riders.c.unset.test", MEMBER, opened))).toMatchObject({
    status: 409,
    data: { error: expect.stringContaining("only admin") as unknown },
  });
});

test("a member sees whether they bookmarked it, and its bookmark form saves or removes it", async () => {
  const page = `at://${GROUP.did}/sh.unset.actor.page/self`;
  const KEY = "3lzy2ji4nxx2k";
  const records = [{ key: KEY, version: "bafyreia" }];
  accounts.communityStanding.mockResolvedValue({
    ok: true,
    standing: { status: "none", tabs: ["public"], admits: false },
  });
  accounts.bookmarks.mockResolvedValue({ ok: true, bookmarks: [{ key: KEY, subject: page, records }] });
  expect(await visit("riders.c.unset.test", MEMBER)).toMatchObject({ bookmark: { saved: true, records } });
  expect(accounts.bookmarks).toHaveBeenCalledWith("t", { subject: page }, expect.anything());
  accounts.bookmarks.mockRejectedValue(new Error("down"));
  expect(await visit("riders.c.unset.test", MEMBER)).toMatchObject({ bookmark: null });

  const post = (fields: Record<string, string>) =>
    ({
      ...(event("riders.c.unset.test", MEMBER) as object),
      request: new Request("https://unset.test/x", { method: "POST", body: new URLSearchParams(fields) }),
    }) as never;
  accounts.addBookmark.mockResolvedValue({ ok: true, records });
  expect(await bookmark(post({ subject: page, key: KEY }))).toEqual({
    kind: "bookmark",
    subject: page,
    key: KEY,
    bookmarked: true,
    records,
  });
  expect(accounts.addBookmark).toHaveBeenCalledWith("t", { subject: page, key: KEY }, expect.anything());
  accounts.removeBookmark.mockResolvedValue({ ok: true });
  expect(await bookmark(post({ subject: page, key: KEY, remove: "1", record: `${KEY} bafyreia` }))).toEqual({
    kind: "bookmark",
    subject: page,
    // A save after it is a new one.
    key: expect.not.stringMatching(KEY) as unknown,
    bookmarked: false,
    records: [],
  });
  expect(accounts.removeBookmark).toHaveBeenCalledWith("t", records, expect.anything());
  expect(await bookmark(post({ subject: page, key: KEY, remove: "1" }))).toMatchObject({ status: 400 });
  expect(accounts.removeBookmark).toHaveBeenCalledTimes(1);
  accounts.addBookmark.mockResolvedValue({ ok: false, code: "bookmarks.full" });
  expect(await bookmark(post({ subject: page, key: KEY }))).toMatchObject({
    status: 409,
    data: { kind: "bookmark", subject: page, key: KEY, error: expect.stringContaining("as many bookmarks") as unknown },
  });
  expect(await bookmark(post({ subject: "nope", key: KEY }))).toMatchObject({ status: 400 });
});

test("a member's own choice of content from other sites reaches the page, and no answer means links only", async () => {
  accounts.communityStanding.mockResolvedValue({ ok: false, code: "service.unavailable" });
  accounts.preferences.mockResolvedValue({ ok: true, preferences: { externalContent: "never" } });
  expect(await visit("riders.c.unset.test", MEMBER)).toMatchObject({ externalContent: "never" });
  accounts.preferences.mockRejectedValue(new Error("down"));
  expect(await visit("riders.c.unset.test", MEMBER)).toMatchObject({
    externalContent: null,
    sensitivePictures: { nudity: "hide", sexual: "hide", porn: "hide", graphicMedia: "hide" },
  });
});

test("Load answers with the item's address, and only an https address", async () => {
  const load = (body: Record<string, string>) =>
    actions.outside({
      request: new Request("https://unset.test/communities/riders?/outside", {
        method: "POST",
        body: new URLSearchParams(body),
      }),
    });
  expect(await load({ address: "https://youtu.be/dQw4w9WgXcQ" })).toEqual({
    kind: "outside",
    outside: "https://youtu.be/dQw4w9WgXcQ",
  });
  expect(await load({ address: "http://youtu.be/dQw4w9WgXcQ" })).toMatchObject({ status: 400 });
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

const SAVED = { saved: [], deleted: [], conflicts: [], refused: [], unsaved: [] };

test("a member editing a tab reads its cards with their keys", async () => {
  accounts.communityStanding.mockResolvedValue({
    ok: true,
    standing: { status: "member", tabs: ["public", "members", "admins"], admits: true },
  });
  accounts.communityMembers.mockResolvedValue({ ok: true, members: [] });
  const owned = [{ kind: "text", text: "Welcome.", rkey: "3jzfcijpj2z2a", cid: "bafy" }];
  accounts.communityTabCards.mockResolvedValue({ ok: true, cards: owned });
  expect(await visit("riders.c.unset.test", MEMBER, "?tab=members&edit")).toMatchObject({ editing: owned });
  expect(accounts.communityTabCards).toHaveBeenCalledWith("t", GROUP.did, "members", expect.anything());
  accounts.communityTabCards.mockResolvedValue({ ok: false, code: "community.not_an_editor" });
  expect(await visit("riders.c.unset.test", MEMBER, "?edit")).toMatchObject({
    editing: null,
    editProblem: expect.stringContaining("admins") as unknown,
  });
});

test("an edit that names no one page this member has opens no editor, and reading still falls back to Public", async () => {
  const as = (...tabs: string[]) =>
    accounts.communityStanding.mockResolvedValue({ ok: true, standing: { status: "member", tabs, admits: false } });
  accounts.communityMembers.mockResolvedValue({ ok: true, members: [] });
  const owned = [{ kind: "text", text: "Staff only.", rkey: "r", cid: "c" }];
  accounts.communityTabCards.mockResolvedValue({ ok: true, cards: owned });
  as("public", "members");
  for (const search of ["tab=staff", "tab=", "tab=admins", "tab=public&tab=members", "tab=public&tab=public"])
    expect(await visit("riders.c.unset.test", MEMBER, `?${search}&edit`), search).toMatchObject({
      tab: "public",
      cards: [WELCOME],
      editing: null,
      editsOther: true,
    });
  accounts.communityStanding.mockResolvedValue({ ok: false, code: "service.unavailable" });
  expect(await visit("riders.c.unset.test", MEMBER, "?tab=admins&edit")).toMatchObject({ editing: null });
  expect(accounts.communityTabCards).not.toHaveBeenCalled();
  as("public", "members", "admins");
  for (const [search, tab] of [
    ["?edit", "public"],
    ["?tab=public&edit", "public"],
    ["?tab=admins&edit", "admins"],
  ] as const) {
    expect(await visit("riders.c.unset.test", MEMBER, search)).toMatchObject({
      tab,
      editing: owned,
      editsOther: false,
    });
    expect(accounts.communityTabCards).toHaveBeenLastCalledWith("t", GROUP.did, tab, expect.anything());
  }
});

/** A save of the editor's form for one new text card, posted to the tab `search` names, from the page of the community `opened`. */
const saving = (search: string, opened: string | null = GROUP.did) =>
  ({
    params: { actor: "riders.c.unset.test" },
    url: new URL(
      `https://unset.test/communities/riders.c.unset.test${search}${opened === null ? "" : `&community=${opened}`}`,
    ),
    locals: { deadline: AbortSignal.timeout(5000), member: MEMBER },
    cookies: { delete: () => undefined, set: () => undefined },
    request: new Request("https://unset.test/", {
      method: "POST",
      body: new URLSearchParams([
        ["op", "edit"],
        ["rkey", ""],
        ["cid", ""],
        ["text", "Hello"],
        ["layout", ""],
        ["surface", ""],
        ["content", ""],
        ["key", "3jzfcijpj2z2k"],
      ]),
    }),
  }) as never;

test("an admin saves the editor's cards to the tab the address names, as the API's save", async () => {
  const done = { ...SAVED, saved: [{ rkey: "r", cid: "c", index: 0 }] };
  accounts.saveCommunityTab.mockResolvedValue({ ok: true, save: done });
  expect(await save(saving("?tab=members&edit"))).toEqual({ error: null, save: done });
  expect(accounts.saveCommunityTab).toHaveBeenCalledWith(
    "t",
    GROUP.did,
    "members",
    [{ rkey: "", cid: "", key: "3jzfcijpj2z2k", text: "Hello" }],
    expect.anything(),
  );
  await save(saving("?tab=public&edit"));
  expect(accounts.saveCommunityTab.mock.calls[1]?.[2]).toBe("public");
  await save(saving("?tab=admins&edit"));
  expect(accounts.saveCommunityTab.mock.calls[2]?.[2]).toBe("admins");
});

/** An admin's answer to someone who asked to join, from the page of the community `opened`. */
const answering = (did: string, opened: string | null = GROUP.did) =>
  ({
    params: { actor: "riders.c.unset.test" },
    url: new URL(`https://unset.test/communities/riders.c.unset.test${opened === null ? "" : `?community=${opened}`}`),
    locals: { deadline: AbortSignal.timeout(5000), member: MEMBER },
    cookies: { delete: () => undefined, set: () => undefined },
    request: new Request("https://unset.test/", { method: "POST", body: new URLSearchParams({ did }) }),
  }) as never;

test("an answer to someone who asked to join goes to the community its page was opened for, or to none", async () => {
  const asker = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
  accounts.answerJoinRequest.mockResolvedValue({ ok: true });
  for (const action of [actions.admit, actions.decline])
    for (const opened of ["did:plc:dddddddddddddddddddddddd", null])
      expect(await action(answering(asker, opened))).toMatchObject({ status: 409 });
  accounts.community.mockResolvedValue({ ok: false, code: "community.unreachable" });
  expect(await actions.admit(answering(asker))).toMatchObject({ status: 503 });
  expect(accounts.answerJoinRequest).not.toHaveBeenCalled();
});

test("an admin lets someone in or turns them down; a refusal from the API is shown", async () => {
  const { admit, decline } = actions;
  accounts.answerJoinRequest.mockResolvedValue({ ok: true });
  expect(await admit(answering("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb"))).toEqual({ answered: "admitted" });
  expect(await decline(answering("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb"))).toEqual({ answered: "declined" });
  expect(accounts.answerJoinRequest.mock.calls.map((call): unknown[] => call.slice(0, 4))).toEqual([
    ["t", GROUP.did, "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb", true],
    ["t", GROUP.did, "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb", false],
  ]);
  accounts.answerJoinRequest.mockResolvedValue({ ok: false, code: "community.request_gone" });
  expect(await admit(answering("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb"))).toMatchObject({ status: 403 });
  expect(await admit(answering("nobody"))).toMatchObject({ status: 400 });
  expect(accounts.answerJoinRequest).toHaveBeenCalledTimes(3);
});

test("a save that names no tab, or one there is not, is refused: it is never taken for the Public tab", async () => {
  for (const search of [
    "?edit",
    "?tab=&edit",
    "?tab=staff&edit",
    "?tab=activity&edit",
    "?tab=public&tab=members&edit",
  ]) {
    expect(await save(saving(search)), search).toMatchObject({
      status: 409,
      data: { error: expect.stringContaining("Reload") as unknown, save: null },
    });
  }
  expect(accounts.saveCommunityTab).not.toHaveBeenCalled();
});

test("a save whose handle belongs to another community now, or that names none, is refused", async () => {
  for (const opened of ["did:plc:dddddddddddddddddddddddd", null]) {
    expect(await save(saving("?tab=public&edit", opened))).toMatchObject({
      status: 409,
      data: { error: expect.stringContaining("another community") as unknown, save: null },
    });
  }
  accounts.community.mockResolvedValue({ ok: false, code: "community.unreachable" });
  expect(await save(saving("?tab=public&edit"))).toMatchObject({ status: 503, data: { save: null } });
  expect(accounts.saveCommunityTab).not.toHaveBeenCalled();
});

test("a non-admin's save, and a non-member's on the Members tab, are refused by the API and say why", async () => {
  accounts.saveCommunityTab.mockResolvedValue({ ok: false, code: "community.not_an_editor" });
  expect(await save(saving("?tab=public&edit"))).toMatchObject({
    status: 403,
    data: { error: expect.stringContaining("admins") as unknown, save: null },
  });
  expect(await save(saving("?tab=members&edit"))).toMatchObject({ status: 403 });
});

test("a card changed elsewhere comes back as a conflict for the editor to show", async () => {
  const conflict = { ...SAVED, conflicts: [{ rkey: "r", index: 0 }] };
  accounts.saveCommunityTab.mockResolvedValue({ ok: true, save: conflict });
  expect(await save(saving("?tab=public&edit"))).toEqual({ error: null, save: conflict });
});

test("an ended session keeps every card unsaved and asks to sign in again, without leaving the page", async () => {
  accounts.saveCommunityTab.mockResolvedValue({ ok: false, code: "login.session_ended", sessionEnded: true });
  expect(await save(saving("?tab=public&edit"))).toMatchObject({
    status: 401,
    data: { save: { stopped: "signed_out", unsaved: [{ rkey: "", index: 0 }] } },
  });
  accounts.saveCommunityTab.mockResolvedValue({ ok: false, code: "login.reconnect" });
  expect(await save(saving("?tab=public&edit"))).toMatchObject({
    status: 401,
    data: { save: { stopped: "session_ended", unsaved: [{ rkey: "", index: 0 }] } },
  });
  accounts.saveCommunityTab.mockResolvedValue({ ok: false, code: "community.tab_sign_in_again" });
  expect(await save(saving("?tab=public&edit"))).toMatchObject({
    status: 403,
    data: { save: { stopped: "scope_missing" } },
  });
});

test("an unreachable host is said as such, and a form that is not the editor's is refused here", async () => {
  accounts.saveCommunityTab.mockResolvedValue({ ok: false, code: "community.unreachable" });
  expect(await save(saving("?tab=public&edit"))).toMatchObject({ status: 503, data: { save: null } });
  accounts.saveCommunityTab.mockResolvedValue({ ok: true, save: { ...SAVED, stopped: "pds_unreachable" } });
  expect(await save(saving("?tab=public&edit"))).toMatchObject({ error: expect.any(String) as unknown });
  accounts.saveCommunityTab.mockClear();
  const bad = {
    ...(saving("?tab=public&edit") as object),
    request: new Request("https://unset.test/", { method: "POST", body: new URLSearchParams({ op: "nope", key: "" }) }),
  };
  expect(await save(bad as never)).toMatchObject({ status: 400 });
  expect(accounts.saveCommunityTab).not.toHaveBeenCalled();
});
