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

test("a friend request is answered; one of any other kind, such as an old follow request, is refused", async () => {
  answer.mockResolvedValue({ ok: true });
  const posted = (kind: string) => {
    const body = new URLSearchParams({ did: "did:plc:bea", kind, answer: "approve" });
    const request = new Request("https://unset.test/notifications?/answer", { method: "POST", body });
    return actions.answer({ ...event(), request });
  };
  expect(await posted("follow")).toMatchObject({ status: 400 });
  expect(answer).not.toHaveBeenCalled();
  expect(await posted("friend")).toEqual({ answered: { did: "did:plc:bea", approved: true } });
  answer.mockResolvedValue({ ok: true, waiting: true });
  expect(await posted("friend")).toEqual({ answered: { did: "did:plc:bea", approved: true, waiting: true } });
});

test("a no to somebody who is a friend by now says so, and not that it was declined", async () => {
  answer.mockResolvedValue({ ok: false, code: "graph.already_friends" });
  const body = new URLSearchParams({ did: "did:plc:bea", kind: "friend", answer: "deny" });
  const request = new Request("https://unset.test/notifications?/answer", { method: "POST", body });
  expect(await actions.answer({ ...event(), request })).toMatchObject({
    status: 409,
    data: { answered: { did: "did:plc:bea", approved: false, friends: true } },
  });
});

test("a session that ended sends the member to sign in", async () => {
  notifications.mockResolvedValue({ ok: false, code: "login.session_ended", sessionEnded: true });
  await expect(load(event())).rejects.toMatchObject({ status: 303 });
});
