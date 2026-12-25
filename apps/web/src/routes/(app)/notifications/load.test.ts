// The page reads its own list beside the requests, marks it seen and hands the shell the marked bell.
import { beforeEach, expect, test, vi } from "vitest";
import { actions, load } from "./+page.server.ts";

const { answer, inbox, notifications, markNotificationsSeen } = vi.hoisted(() => ({
  answer: vi.fn(),
  inbox: vi.fn(),
  notifications: vi.fn(),
  markNotificationsSeen: vi.fn(),
}));
vi.mock("#lib/server/runtime.ts", () => ({ config: {} }));
vi.mock("#lib/server/compose.ts", () => ({
  services: () => ({ accounts: { answer, inbox, notifications, markNotificationsSeen } }),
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

const event = (query = "", headers: Record<string, string> = {}) =>
  ({
    request: new Request("https://unset.test/notifications", { headers }),
    url: new URL(`https://unset.test/notifications${query}`),
    locals: { member: { token: "t", did: "did:plc:alice" }, deadline: AbortSignal.timeout(5000) },
    cookies: { delete: vi.fn(), set: vi.fn(), get: vi.fn() },
  }) as unknown as Parameters<typeof load>[0];

beforeEach(() => {
  vi.resetAllMocks();
  inbox.mockResolvedValue({ ok: true, inbox: { requests: [] } });
});

test("a visit lists the entries as they were and hands the shell a bell marked seen", async () => {
  notifications.mockResolvedValue({ ok: true, list: { entries: [ENTRY], count: 1, more: false } });
  markNotificationsSeen.mockResolvedValue({ ok: true });
  const data = await loaded();
  expect(notifications).toHaveBeenCalledWith("t", expect.anything(), 50);
  expect(markNotificationsSeen).toHaveBeenCalledWith("t", expect.anything(), ENTRY.id);
  expect(data).toMatchObject({ inbox: { entries: [{ id: ENTRY.id, seen: false }] }, requests: [] });
  expect(data.bell).toMatchObject({ state: "ready", count: 0, entries: [{ id: ENTRY.id, seen: true }] });
});

test.each([
  ["cross-site", 0],
  ["same-site", 0],
  ["same-origin", 1],
  ["none", 1],
])("a visit begun from %s marks the list seen %i times, and always shows it", async (site, times) => {
  notifications.mockResolvedValue({ ok: true, list: { entries: [ENTRY], count: 1, more: false } });
  markNotificationsSeen.mockResolvedValue({ ok: true });
  const data = (await load(event("", { "sec-fetch-site": site }))) as Loaded;
  expect(markNotificationsSeen).toHaveBeenCalledTimes(times);
  expect(data).toMatchObject({ inbox: { entries: [{ id: ENTRY.id }] }, bell: { count: times === 0 ? 1 : 0 } });
});

test("a long inbox is read from the part the address names, and says where the next one starts", async () => {
  notifications.mockResolvedValue({ ok: true, list: { entries: [], count: 0, more: false } });
  inbox.mockImplementation(async (_token, _deadline, cursor) => ({
    ok: true,
    inbox: { requests: [], ...(cursor === undefined ? { cursor: "3kaaa" } : {}) },
  }));
  expect(await loaded()).toMatchObject({ part: null, nextPart: "3kaaa" });
  expect(await loaded("?more=3kaaa")).toMatchObject({ part: "3kaaa", nextPart: null });
});

test("notifications held back are said to wait, and the bell keeps its count", async () => {
  notifications.mockResolvedValue({ ok: true, list: { entries: [ENTRY], count: 1, more: false, heldBack: true } });
  markNotificationsSeen.mockResolvedValue({ ok: true });
  expect(await loaded()).toMatchObject({ inbox: { heldBack: true }, bell: { heldBack: true, count: 1 } });
});

test("a mark that fails keeps the bell's count", async () => {
  notifications.mockResolvedValue({ ok: true, list: { entries: [ENTRY], count: 1, more: false } });
  markNotificationsSeen.mockResolvedValue({ ok: false, code: "service.unavailable", sessionEnded: false });
  expect((await loaded()).bell).toMatchObject({ state: "ready", count: 1 });
});

test("an inbox that cannot answer shows the page without a list and leaves the shell's bell alone", async () => {
  notifications.mockResolvedValue({ ok: false, code: "service.unavailable", sessionEnded: false });
  const data = await loaded();
  expect(data.inbox).toBeNull();
  expect(data).not.toHaveProperty("bell");
  expect(markNotificationsSeen).not.toHaveBeenCalled();
});

const REQUEST = "id:3lzy2ji4nxx2k";
const answerTo = (fields: Record<string, string>) => {
  const body = new URLSearchParams({ did: "did:plc:bea", kind: "friend", answer: "approve", ...fields });
  const request = new Request("https://unset.test/notifications?/answer", { method: "POST", body });
  return actions.answer({ ...event(), request });
};

test("each request is listed with its name, which its answer sends back", async () => {
  notifications.mockResolvedValue({ ok: true, list: { entries: [], count: 0, more: false } });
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
