// The page reads its own list beside the requests and marks nothing; its posts mark or dismiss up to the entry it named.
import { beforeEach, expect, test, vi } from "vitest";
import { actions, load } from "./+page.server.ts";

const { answer, dismissNotificationsUpTo, inbox, notifications, markNotificationsSeen } = vi.hoisted(() => ({
  dismissNotificationsUpTo: vi.fn(),
  answer: vi.fn(),
  inbox: vi.fn(),
  notifications: vi.fn(),
  markNotificationsSeen: vi.fn(),
}));
vi.mock("#lib/server/runtime.ts", () => ({ config: {} }));
vi.mock("#lib/server/compose.ts", () => ({
  services: () => ({ accounts: { answer, dismissNotificationsUpTo, inbox, notifications, markNotificationsSeen } }),
}));

const ENTRY = {
  id: "0b0b0b0b-0000-4000-8000-000000000001",
  reason: "follow_accepted",
  text: null,
  plugin: null,
  place: null,
  topic: "bea.example.com",
  sentAt: "2026-12-09T10:00:00.000Z",
  seen: false,
};

type Loaded = Exclude<Awaited<ReturnType<typeof load>>, void>;
const loaded = async (query = ""): Promise<Loaded> => (await load(event(query))) as Loaded;

const list = (answered: object) =>
  notifications.mockResolvedValue({ ok: true, list: { next: null, heldBack: false, ...answered } });

const event = (query = "") =>
  ({
    request: new Request("https://unset.test/notifications"),
    url: new URL(`https://unset.test/notifications${query}`),
    locals: { member: { token: "t", did: "did:plc:alice" }, deadline: AbortSignal.timeout(5000) },
    cookies: { delete: vi.fn(), set: vi.fn(), get: vi.fn() },
  }) as unknown as Parameters<typeof load>[0];

beforeEach(() => {
  vi.resetAllMocks();
  inbox.mockResolvedValue({ ok: true, inbox: { requests: [] } });
});

const CURSOR = `1796630400000000_${ENTRY.id}`;

test.each(["", "?f=unread", `?older=${CURSOR}`, `?n=${ENTRY.id}`])(
  "opening, filtering or paging (%s) marks nothing and hands the shell no bell of its own",
  async (query) => {
    list({ entries: [ENTRY], count: 1 });
    const data = await loaded(query);
    expect(data).toMatchObject({ inbox: { entries: [{ id: ENTRY.id, seen: false }] }, requests: [] });
    expect(data).not.toHaveProperty("bell");
    expect(markNotificationsSeen).not.toHaveBeenCalled();
  },
);

test("50 rows are asked for, filtered by the server, and the next page starts where this one ended", async () => {
  list({ entries: [ENTRY], count: 51, next: CURSOR });
  expect(await loaded("?f=unread")).toMatchObject({ filter: "unread", older: null, inbox: { next: CURSOR } });
  expect(notifications).toHaveBeenLastCalledWith("t", expect.anything(), 50, { filter: "unread" });
  expect(await loaded(`?older=${CURSOR}`)).toMatchObject({ filter: "all", older: CURSOR });
  expect(notifications).toHaveBeenLastCalledWith("t", expect.anything(), 50, { after: CURSOR });
  await loaded("?f=evil&older=nope");
  expect(notifications).toHaveBeenLastCalledWith("t", expect.anything(), 50, {});
});

test("the requests' own paging and that of the notifications leave each other alone", async () => {
  list({ entries: [ENTRY], count: 1, next: CURSOR });
  inbox.mockResolvedValue({ ok: true, inbox: { requests: [], cursor: "3kbbb" } });
  const data = await loaded(`?more=3kaaa&older=${CURSOR}`);
  expect(data).toMatchObject({ part: "3kaaa", nextPart: "3kbbb", older: CURSOR, inbox: { next: CURSOR } });
  expect(inbox).toHaveBeenCalledWith("t", expect.anything(), "3kaaa");
  expect(notifications).toHaveBeenCalledWith("t", expect.anything(), 50, { after: CURSOR });
});

test("the page is told when somebody's request could not be read", async () => {
  list({ entries: [ENTRY], count: 1 });
  expect(await loaded()).toMatchObject({ requests: [], requestsIncomplete: false });
  inbox.mockResolvedValue({ ok: true, inbox: { requests: [], incomplete: true } });
  expect(await loaded()).toMatchObject({ requests: [], requestsIncomplete: true });
});

const post = (name: "seen" | "dismissAll", query = "") => {
  const body = new URLSearchParams({ upTo: ENTRY.id });
  const request = new Request(`https://unset.test/notifications?/${name}${query}`, { method: "POST", body });
  return actions[name]({ ...event(`?/${name}${query}`), request });
};

test("marking reaches up to the entry the page named", async () => {
  markNotificationsSeen.mockResolvedValue({ ok: true });
  expect(await post("seen")).toEqual({ seen: true });
  expect(markNotificationsSeen).toHaveBeenCalledWith("t", expect.anything(), ENTRY.id);
});

test("the whole inbox is only dismissed from the newest page of All", async () => {
  dismissNotificationsUpTo.mockResolvedValue({ ok: true });
  for (const part of ["&f=unread", "&f=security", `&older=${CURSOR}`])
    expect(await post("dismissAll", part)).toMatchObject({ status: 400 });
  expect(dismissNotificationsUpTo).not.toHaveBeenCalled();
  await expect(post("dismissAll")).rejects.toMatchObject({ status: 303, location: "/notifications" });
  expect(dismissNotificationsUpTo).toHaveBeenCalledWith("t", expect.anything(), ENTRY.id);
});

test("a long inbox is read from the part the address names, and says where the next one starts", async () => {
  list({ entries: [], count: 0 });
  inbox.mockImplementation(async (_token, _deadline, cursor) => ({
    ok: true,
    inbox: { requests: [], ...(cursor === undefined ? { cursor: "3kaaa" } : {}) },
  }));
  expect(await loaded()).toMatchObject({ part: null, nextPart: "3kaaa" });
  expect(await loaded("?more=3kaaa")).toMatchObject({ part: "3kaaa", nextPart: null });
});

test("notifications held back are said to wait", async () => {
  list({ entries: [ENTRY], count: 1, heldBack: true });
  expect(await loaded()).toMatchObject({ inbox: { heldBack: true } });
});

test("an inbox that cannot answer shows the page without a list", async () => {
  notifications.mockResolvedValue({ ok: false, code: "service.unavailable", sessionEnded: false });
  const data = await loaded();
  expect(data.inbox).toBeNull();
});

const REQUEST = "id:3lzy2ji4nxx2k";
const answerTo = (fields: Record<string, string>) => {
  const body = new URLSearchParams({ did: "did:plc:bea", kind: "friend", answer: "approve", ...fields });
  const request = new Request("https://unset.test/notifications?/answer", { method: "POST", body });
  return actions.answer({ ...event(), request });
};

test("each request is listed with its name, which its answer sends back", async () => {
  list({ entries: [], count: 0 });
  const listed = { did: "did:plc:bea", kind: "friend", createdAt: "2026-12-09T10:00:00.000Z", request: REQUEST };
  inbox.mockResolvedValue({ ok: true, inbox: { requests: [listed] } });
  expect((await loaded()).requests).toEqual([listed]);
  answer.mockResolvedValue({ ok: true });
  for (const [said, approved] of [
    ["approve", true],
    ["deny", false],
  ] as const) {
    await answerTo({ request: REQUEST, answer: said });
    expect(answer).toHaveBeenLastCalledWith("t", "did:plc:bea", REQUEST, approved, expect.anything());
  }
});

test("a friend request is answered; one of any other kind, such as an old follow request, is refused", async () => {
  answer.mockResolvedValue({ ok: true });
  expect(await answerTo({ request: REQUEST, kind: "follow" })).toMatchObject({ status: 400 });
  expect(answer).not.toHaveBeenCalled();
  const answered = { did: "did:plc:bea", request: REQUEST, approved: true };
  expect(await answerTo({ request: REQUEST })).toEqual({ answered });
  answer.mockResolvedValue({ ok: true, waiting: true });
  expect(await answerTo({ request: REQUEST })).toEqual({ answered: { ...answered, waiting: true } });
});

test("an answer to a request that is not the one that waits says so, and one that names none is sent nowhere", async () => {
  const refused = {
    status: 409,
    data: { error: "That request has changed or is gone, so nothing was done.", changed: true },
  };
  answer.mockResolvedValue({ ok: false, code: "graph.friendship_changed", sessionEnded: false });
  expect(await answerTo({ request: REQUEST })).toMatchObject(refused);
  expect(answer).toHaveBeenCalledTimes(1);
  expect(await answerTo({})).toMatchObject(refused);
  expect(await answerTo({ request: "" })).toMatchObject(refused);
  expect(answer).toHaveBeenCalledTimes(1);
});

test("a failed answer says whose request it was to, as a name is only unique for its sender", async () => {
  answer.mockResolvedValue({ ok: false, code: "service.unavailable", sessionEnded: false });
  expect(await answerTo({ request: REQUEST })).toMatchObject({ data: { did: "did:plc:bea", request: REQUEST } });
});

test("a no to somebody who is a friend by now says so, and not that it was declined", async () => {
  answer.mockResolvedValue({ ok: false, code: "graph.already_friends" });
  expect(await answerTo({ request: REQUEST, answer: "deny" })).toMatchObject({
    status: 409,
    data: { answered: { did: "did:plc:bea", request: REQUEST, approved: false, friends: true } },
  });
});

test("a session that ended sends the member to sign in", async () => {
  notifications.mockResolvedValue({ ok: false, code: "login.session_ended", sessionEnded: true });
  await expect(load(event())).rejects.toMatchObject({ status: 303 });
});
