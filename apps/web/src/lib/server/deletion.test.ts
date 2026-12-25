// The shell and Settings › Account load side by side and show the same deletion state, which a request asks for once.
import { beforeEach, expect, test, vi } from "vitest";
import { load as shell } from "../../routes/(app)/+layout.server.ts";
import { actions, load as account } from "../../routes/(app)/settings/account/+page.server.ts";

const api = vi.hoisted(() => ({ deletionState: vi.fn(), requestDeletion: vi.fn() }));
vi.mock("#lib/server/runtime.ts", () => ({ config: { CHAT_ORIGIN: undefined, UNSET_ENV: "test" } }));
vi.mock("#lib/server/compose.ts", () => {
  const refused = async () => ({ ok: false, code: "api.unavailable" });
  const others = { notifications: refused, profile: refused, confirmMethods: refused, trust: refused };
  return {
    services: () => ({
      accounts: { ...api, ...others, officialAccounts: async () => [], signInServer: async () => null },
    }),
  };
});

const request = { id: "r1", requestedAt: "2026-12-14T23:00:00.000Z" };
const state = (asked: typeof request | null) => ({
  ok: true,
  state: { request: asked, begun: null, waitS: 259200, windowS: 604800, deleted: ["profile"], kept: [] },
});

/** One request of the member's, as both loads and the actions get it. */
function visit() {
  const event = {
    depends: () => undefined,
    url: new URL("https://unset.test/settings/account"),
    request: new Request("https://unset.test/settings/account"),
    cookies: { get: () => undefined, set: () => undefined, delete: () => undefined },
    locals: { member: { token: "t", did: "did:plc:alice" }, deadline: AbortSignal.timeout(5000) },
  };
  const loads = async () => {
    const [layout, page] = await Promise.all([shell(event as never), account(event as never)]);
    const seen: unknown[] = [layout?.deletion, page?.deletion];
    return seen;
  };
  return { event, loads };
}

beforeEach(() => vi.resetAllMocks());

test("one request asks once, and each load keeps the fields it shows", async () => {
  api.deletionState.mockResolvedValue(state(request));
  expect(await visit().loads()).toEqual([
    { request, begun: null },
    { request, begun: null, waitS: 259200, windowS: 604800, deleted: ["profile"], kept: [] },
  ]);
  expect(api.deletionState).toHaveBeenCalledTimes(1);
  expect(api.deletionState).toHaveBeenCalledWith("t", expect.anything());
});

test("the account page asks by itself when only it loads", async () => {
  api.deletionState.mockResolvedValue(state(null));
  expect((await account(visit().event as never))?.deletion).toMatchObject({ request: null });
  expect(api.deletionState).toHaveBeenCalledTimes(1);
});

test("a read that fails is unavailable in the banner and nothing on the page", async () => {
  api.deletionState.mockResolvedValueOnce({ ok: false, code: "api.unavailable" });
  expect(await visit().loads()).toEqual(["unavailable", null]);
  api.deletionState.mockRejectedValueOnce(new Error("backend down"));
  expect(await visit().loads()).toEqual(["unavailable", null]);
  expect(api.deletionState).toHaveBeenCalledTimes(2);
});

test("the page after an action, and the next request, show the state as it is then", async () => {
  api.deletionState.mockResolvedValue(state(null));
  api.requestDeletion.mockImplementation(async () => {
    api.deletionState.mockResolvedValue(state(request));
    return { ok: true };
  });
  const { event, loads } = visit();
  expect(await actions.requestDeletion(event as never)).toEqual({ requested: true });
  expect(await loads()).toMatchObject([{ request }, { request }]);
  api.deletionState.mockResolvedValue(state(null));
  expect(await visit().loads()).toMatchObject([{ request: null }, { request: null }]);
});
