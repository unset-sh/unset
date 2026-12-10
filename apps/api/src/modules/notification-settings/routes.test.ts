// GET and PATCH /me/notification-settings: the caller's own senders, built from what can notify them.
import { describe, expect, test } from "bun:test";
import { internalApi } from "../../server/internal-api.ts";
import { testDeps, WEB_ORIGIN } from "../../server/test-deps.ts";
import type { Did } from "../../domains/identity/index.ts";
import { createNotificationSettings, type SettingsStore } from "../../domains/notifications/settings.ts";
import { createNotificationSettingsService, type NotifyingPlugin } from "./service.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;

function app(
  stored: unknown,
  options: { plugins?: NotifyingPlugin[]; allow?: boolean; signedIn?: boolean; conflict?: boolean } = {},
) {
  let record = stored;
  const plugins = options.plugins ?? [{ name: "hello", title: "Hello" }];
  const store: SettingsStore = {
    load: async () => ({ ok: true, value: record, cid: record === null ? null : "cid" }),
    saveOver: async (_did, value) => {
      if (options.conflict) return { ok: false, failure: "conflict" };
      record = value;
      return { ok: true };
    },
  };
  const settings = createNotificationSettings({
    store,
    cache: {
      get: async () => null,
      put: async () => undefined,
      fill: async () => undefined,
      drop: async () => undefined,
    },
    serialize: (_did, work) => work(),
    watch: async () => {},
    now: () => "2026-12-10T00:00:00.000Z",
  });
  const api = internalApi(
    testDeps({
      sessions: {
        current: async () => (options.signedIn === false ? null : { did: DID, expiresAt: new Date() }),
      },
      authorizer: { may: async () => (options.allow === false ? "deny" : "allow") },
      notificationSettings: createNotificationSettingsService(settings, async () => plugins),
    }),
  );
  return { api, stored: () => record };
}

const patch = (changes: unknown) =>
  new Request("http://backend/me/notification-settings", {
    method: "PATCH",
    headers: { "content-type": "application/json", origin: WEB_ORIGIN, cookie: "s=1" },
    body: JSON.stringify({ changes }),
  });

describe("/me/notification-settings", () => {
  test("lists security locked, people, and each plugin with the notify grant, all on with no record", async () => {
    const response = await app(null).api.handle(new Request("http://backend/me/notification-settings"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: [
        { source: "security", locked: true, show: true, badge: true },
        { source: "people", locked: false, show: true, badge: true },
        { source: "plugin:hello", locked: false, show: true, badge: true, plugin: { name: "hello", title: "Hello" } },
      ],
    });
  });

  test("a plugin that lost the grant leaves the list, though its entry is kept", async () => {
    const { api } = app({ sources: [{ source: "plugin:hello", show: false }] }, { plugins: [] });
    const body = (await (await api.handle(new Request("http://backend/me/notification-settings"))).json()) as {
      data: { source: string }[];
    };
    expect(body.data.map((s) => s.source)).toEqual(["security", "people"]);
  });

  test("a change is saved and answered with the new list", async () => {
    const { api, stored } = app(null);
    const response = await api.handle(patch([{ source: "plugin:hello", show: false }]));
    expect(response.status).toBe(200);
    expect(stored()).toMatchObject({ sources: [{ source: "plugin:hello", show: false, badge: true }] });
    const body = (await response.json()) as { data: { source: string; show: boolean }[] };
    expect(body.data.find((s) => s.source === "plugin:hello")?.show).toBe(false);
  });

  test("security cannot be turned off", async () => {
    const { api, stored } = app(null);
    const response = await api.handle(patch([{ source: "security", show: false }]));
    expect(response.status).toBe(422);
    expect(stored()).toBeNull();
  });

  test("a plugin not listed is refused", async () => {
    const response = await app(null).api.handle(patch([{ source: "plugin:other", show: false }]));
    expect(response.status).toBe(422);
  });

  test("a record changed elsewhere answers conflict", async () => {
    const response = await app(null, { conflict: true }).api.handle(patch([{ source: "people", badge: false }]));
    expect(response.status).toBe(409);
  });

  test("signed out, or refused by the authorizer, reads and changes nothing", async () => {
    const out = app(null, { signedIn: false });
    expect((await out.api.handle(new Request("http://backend/me/notification-settings"))).status).toBe(401);
    const denied = app(null, { allow: false });
    expect((await denied.api.handle(new Request("http://backend/me/notification-settings"))).status).toBe(403);
    expect((await denied.api.handle(patch([{ source: "people", show: false }]))).status).toBe(403);
    expect(denied.stored()).toBeNull();
  });
});
