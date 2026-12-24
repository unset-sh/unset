// GET and PATCH /me/notification-settings: the caller's own senders, built from what can notify them.
import { describe, expect, test } from "bun:test";
import { internalApi } from "../../../app.ts";
import { testDeps, WEB_ORIGIN } from "../../../app-tests/test-deps/index.ts";
import type { Did } from "../../../shared/identity/index.ts";
import type { PrivateRecordStore } from "../private-record.ts";
import type { ChoicesStore, Hold } from "./contracts.ts";
import { createNotificationSettings } from "./settings.ts";
import { createNotificationSettingsService, type MemberCommunity, type NotifyingPlugin } from "./service.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const GROUP = "did:plc:gggggggggggggggggggggggg" as Did;
const RIDERS: MemberCommunity = { did: GROUP, handle: "riders.c.unset.test", displayName: "Riders" };

/** One member's row while a save runs, which is all these tests need of it (wiring/notification-choices.integration.test.ts has the real one). */
function heldChoices(): ChoicesStore {
  let holds: readonly Hold[] = [];
  return {
    of: async () => ({
      settings: null,
      muted: holds.map(({ source }) => source),
      holds,
      hides: 0,
      known: false,
      due: true,
      version: 0,
    }),
    mute: async (_userId, sources, by) => {
      holds = sources.map((source) => ({ source, by }));
      return 0;
    },
    unmute: async () => void (holds = []),
    wait: async () => {},
    saved: async () => void (holds = []),
    read: async () => {},
    failed: async () => {},
    changed: async () => {},
  };
}

function app(
  stored: unknown,
  options: {
    plugins?: NotifyingPlugin[];
    communities?: MemberCommunity[] | null;
    allow?: boolean;
    signedIn?: boolean;
    conflict?: boolean;
  } = {},
) {
  let record = stored;
  const plugins = options.plugins ?? [{ name: "hello", title: "Hello" }];
  const store: PrivateRecordStore = {
    load: async () => ({ ok: true, value: record, cid: record === null ? null : "cid" }),
    saveOver: async (_did, value) => {
      if (options.conflict) return { ok: false, failure: "conflict" };
      record = value;
      return { ok: true };
    },
  };
  const settings = createNotificationSettings({
    store,
    choices: heldChoices(),
    serialize: (_did, work) => work(),
    watch: async () => {},
    now: () => "2026-12-10T00:00:00.000Z",
  });
  const api = internalApi(
    testDeps({
      sessions: {
        current: async () => (options.signedIn === false ? null : { did: DID, expiresAt: new Date() }),
        viewer: async () =>
          options.signedIn === false ? null : { did: DID, userId: "u", sessionId: "s", sessionCreatedAt: new Date(0) },
      },
      authorizer: { may: async () => (options.allow === false ? "deny" : "allow") },
      notificationSettings: createNotificationSettingsService(
        settings,
        async () => plugins,
        async () => (options.communities === undefined ? [] : options.communities),
      ),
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
        { source: "communities", locked: false, show: true, badge: true },
        { source: "plugin:hello", locked: false, show: true, badge: true, plugin: { name: "hello", title: "Hello" } },
      ],
    });
  });

  test("a plugin that lost the grant leaves the list, though its entry is kept", async () => {
    const { api } = app({ notifications: { sources: [{ source: "plugin:hello", show: false }] } }, { plugins: [] });
    const body = (await (await api.handle(new Request("http://backend/me/notification-settings"))).json()) as {
      data: { source: string }[];
    };
    expect(body.data.map((s) => s.source)).toEqual(["security", "people", "communities"]);
  });

  test("a change is saved and answered with the new list", async () => {
    const { api, stored } = app(null);
    const response = await api.handle(patch([{ source: "plugin:hello", show: false }]));
    expect(response.status).toBe(200);
    expect(stored()).toMatchObject({
      notifications: { sources: [{ source: "plugin:hello", show: false, badge: true }] },
    });
    const body = (await response.json()) as { data: { source: string; show: boolean }[] };
    expect(body.data.find((s) => s.source === "plugin:hello")?.show).toBe(false);
  });

  test("each community the caller is in has its own row, which follows the communities one until changed", async () => {
    const { api, stored } = app(
      { notifications: { sources: [{ source: "communities", badge: false }] } },
      { communities: [RIDERS] },
    );
    const listed = (await (await api.handle(new Request("http://backend/me/notification-settings"))).json()) as {
      data: { source: string; locked: boolean; show: boolean; badge: boolean; community?: unknown }[];
    };
    expect(listed.data.find((s) => s.source === `community:${GROUP}`)).toEqual({
      source: `community:${GROUP}`,
      locked: false,
      show: true,
      badge: false,
      community: RIDERS,
    });
    expect((await api.handle(patch([{ source: `community:${GROUP}`, badge: true, show: false }]))).status).toBe(200);
    expect(stored()).toMatchObject({
      notifications: {
        sources: [
          { source: "communities", badge: false },
          { source: `community:${GROUP}`, show: false, badge: true },
        ],
      },
    });
  });

  test("a community the caller is not in, or communities that cannot be read, take no change", async () => {
    const other = `community:did:plc:hhhhhhhhhhhhhhhhhhhhhhhh`;
    expect(
      (await app(null, { communities: [RIDERS] }).api.handle(patch([{ source: other, show: false }]))).status,
    ).toBe(422);
    const unread = app(null, { communities: null });
    const body = (await (await unread.api.handle(new Request("http://backend/me/notification-settings"))).json()) as {
      data: { source: string }[];
    };
    expect(body.data.map((s) => s.source)).toEqual(["security", "people", "communities", "plugin:hello"]);
    expect((await unread.api.handle(patch([{ source: `community:${GROUP}`, show: false }]))).status).toBe(422);
    expect((await unread.api.handle(patch([{ source: "communities", show: false }]))).status).toBe(200);
  });

  test("a community whose DID no settings entry can name gets no row of its own", async () => {
    const web = { did: "did:web:groups.example.com" as Did, handle: "web.example.com" };
    const body = (await (
      await app(null, { communities: [RIDERS, web] }).api.handle(new Request("http://backend/me/notification-settings"))
    ).json()) as { data: { source: string }[] };
    expect(body.data.map((s) => s.source)).toEqual([
      "security",
      "people",
      "communities",
      `community:${GROUP}`,
      "plugin:hello",
    ]);
  });

  test("security cannot be turned off", async () => {
    const { api, stored } = app(null);
    const response = await api.handle(patch([{ source: "security", show: false }]));
    expect(response.status).toBe(422);
    expect(stored()).toBeNull();
  });

  test("a reset says what the caller was shown, and is refused when that is no longer so", async () => {
    const { api, stored } = app({ notifications: { sources: [{ source: "people", show: false }] } });
    const reset = { source: "people", reset: true };
    expect((await api.handle(patch([reset]))).status).toBe(422);
    expect((await api.handle(patch([{ ...reset, was: { show: true, badge: true } }]))).status).toBe(409);
    expect(stored()).toEqual({ notifications: { sources: [{ source: "people", show: false }] } });
    expect((await api.handle(patch([{ ...reset, was: { show: false, badge: true } }]))).status).toBe(200);
    expect(stored()).toMatchObject({ notifications: { sources: [] } });
  });

  test("a plugin not listed is refused", async () => {
    const response = await app(null).api.handle(patch([{ source: "plugin:other", show: false }]));
    expect(response.status).toBe(422);
  });

  test("one sender more than the list holds answers that it is full, and changes nothing", async () => {
    const full = {
      notifications: { sources: Array.from({ length: 500 }, (_, n) => ({ source: `plugin:p${n}`, show: false })) },
    };
    const { api, stored } = app(full);
    const response = await api.handle(patch([{ source: "people", show: false }]));
    expect([response.status, await response.json()]).toEqual([422, expect.objectContaining({ code: "settings_full" })]);
    expect(stored()).toEqual(full);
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
