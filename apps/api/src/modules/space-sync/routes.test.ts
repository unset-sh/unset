import { describe, expect, test } from "bun:test";
import type { Did } from "../../domains/identity/index.ts";
import { createSpaceNotify } from "../../domains/graph/space-notify.ts";
import { internalApi } from "../../server/http/internal-api.ts";
import { testDeps } from "../../server/http/test-deps/index.ts";

const ME = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const INBOX = `at:space/${ME}/sh.unset.space.inbox/self`;
const notify = createSpaceNotify(new Uint8Array(32).fill(1), "https://unset.test");
const token = notify.registration(INBOX)?.token ?? "";
const PRIVATE = `at:space/${ME}/sh.unset.space.private/self`;

function app(overrides: Record<string, unknown> = {}) {
  const changed: Did[] = [];
  const settingsChanged: Did[] = [];
  const api = internalApi(
    testDeps({
      spaceNotify: notify,
      graphChanged: async (did: Did) => void changed.push(did),
      settingsChanged: async (did: Did) => void settingsChanged.push(did),
      ...overrides,
    }),
  );
  return { api, changed, settingsChanged };
}

const post = (path: string, body: unknown) =>
  new Request(`http://backend/xrpc/com.atproto.space.${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("space host notifications", () => {
  test("confirms a registration unset issued, and refuses any other", async () => {
    const { api } = app();
    const ok = await api.handle(post("confirmRegistration", { space: INBOX, token, challenge: "abc" }));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ challenge: "abc" });
    const wrong = await api.handle(post("confirmRegistration", { space: INBOX, token: "nope", challenge: "abc" }));
    expect(wrong.status).toBe(403);
  });

  test("an update with the inbox's token queues its owner; a forged one queues nobody", async () => {
    const { api, changed } = app();
    const update = { $type: "com.atproto.space.defs#repoWrite", repo: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" };
    expect((await api.handle(post("notifySpaceUpdate", { space: INBOX, token, update }))).status).toBe(200);
    expect((await api.handle(post("notifySpaceUpdate", { space: INBOX, token: "x", update }))).status).toBe(403);
    const other = `at:space/${ME}/sh.unset.space.followers/self`;
    expect((await api.handle(post("notifySpaceUpdate", { space: other, token, update }))).status).toBe(403);
    expect(changed).toEqual([ME]);
  });

  test("without a notify key every call is refused, and a queue that fails answers unavailable", async () => {
    const off = app({ spaceNotify: undefined });
    expect((await off.api.handle(post("notifySpaceUpdate", { space: INBOX, token, update: {} }))).status).toBe(403);
    const down = app({ graphChanged: () => Promise.reject(new Error("db")) });
    expect((await down.api.handle(post("notifySpaceUpdate", { space: INBOX, token, update: {} }))).status).toBe(503);
  });

  test("an update to the private space drops the member's settings copy and queues no graph visit", async () => {
    const { api, changed, settingsChanged } = app();
    const privateToken = notify.registration(PRIVATE)?.token ?? "";
    for (const update of [
      { $type: "com.atproto.space.defs#repoWrite", repo: ME },
      { $type: "com.atproto.space.notifySpaceUpdate#registrationExpired", spaceRev: "3abc" },
    ])
      expect(
        (await api.handle(post("notifySpaceUpdate", { space: PRIVATE, token: privateToken, update }))).status,
      ).toBe(200);
    expect((await api.handle(post("notifySpaceUpdate", { space: PRIVATE, token, update: {} }))).status).toBe(403);
    expect(settingsChanged).toEqual([ME, ME]);
    expect(changed).toEqual([]);
  });
});
