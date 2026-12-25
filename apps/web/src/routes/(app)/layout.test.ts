// The shell's load reads nothing from the address, so SvelteKit runs it again only when the bell or chat count changes.
import { expect, test, vi } from "vitest";
import { load } from "./+layout.server.ts";

const { notifications, deletionState } = vi.hoisted(() => ({ notifications: vi.fn(), deletionState: vi.fn() }));
vi.mock("#lib/server/runtime.ts", () => ({ config: { CHAT_ORIGIN: undefined } }));
vi.mock("#lib/server/compose.ts", () => ({
  services: () => ({ accounts: { notifications, deletionState, officialAccounts: async () => [] } }),
}));

const pending = {
  id: "r1",
  requestedAt: "2026-12-14T23:00:00.000Z",
  deletableFrom: "2026-12-17T23:00:00.000Z",
  expiresAt: "2026-12-24T23:00:00.000Z",
};
const begun = { at: "2026-12-14T23:00:00.000Z", signInUntil: null };
const state = (request: typeof pending | null, begunOne: typeof begun | null = null) => ({
  ok: true,
  state: { request, begun: begunOne, waitS: 259200, windowS: 604800, deleted: [], kept: [] },
});

test("the shell's load depends on the bell and chat count, never the address", async () => {
  deletionState.mockResolvedValue(state(null));
  notifications.mockResolvedValue({ ok: true, list: { entries: [], count: 0, next: null } });
  const depends = vi.fn();
  const event = {
    depends,
    get url(): never {
      throw new Error("the shell's load read the address");
    },
    request: new Request("https://unset.test/home"),
    cookies: {},
    locals: { member: { token: "t", did: "did:plc:alice" }, deadline: AbortSignal.timeout(5000) },
  } as unknown as Parameters<typeof load>[0];
  const data = await load(event);
  expect(depends).toHaveBeenCalledWith("app:bell", "app:chat-count");
  expect(notifications).toHaveBeenCalledWith("t", expect.anything(), 5, {});
  expect(data).toMatchObject({
    ownActor: "did:plc:alice",
    bell: { state: "ready", count: 0 },
    deletion: { request: null },
  });
});

test("a pending deletion request reaches every page, and one that cannot be read says so", async () => {
  notifications.mockResolvedValue({ ok: true, list: { entries: [], count: 0, next: null } });
  const event = () =>
    ({
      depends: () => undefined,
      request: new Request("https://unset.test/home"),
      cookies: {},
      locals: { member: { token: "t", did: "did:plc:alice" }, deadline: AbortSignal.timeout(5000) },
    }) as unknown as Parameters<typeof load>[0];
  deletionState.mockResolvedValue(state(pending));
  expect(await load(event())).toMatchObject({ deletion: { request: pending, begun: null } });
  deletionState.mockResolvedValue(state(null, begun));
  expect(await load(event())).toMatchObject({ deletion: { request: null, begun } });
  deletionState.mockResolvedValue({ ok: false, code: "api.unavailable" });
  expect(await load(event())).toMatchObject({ deletion: "unavailable" });
  deletionState.mockRejectedValue(new Error("backend down"));
  expect(await load(event())).toMatchObject({ deletion: "unavailable" });
});
