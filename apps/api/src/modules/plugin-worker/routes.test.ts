import { describe, expect, test } from "bun:test";
import type { PluginEvent } from "../../domains/plugins/events.ts";
import { internalApi } from "../../server/internal-api.ts";
import { testDeps } from "../../server/test-deps.ts";
import type { PluginWorkerPort } from "./contracts.ts";

const TOKEN = "T".repeat(43);
const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const EVENT = { did: DID, plugin: "hello", event: "sh.unset.plugin.event.hourly", input: { at: "x" } };

function port(overrides: Partial<PluginWorkerPort> = {}) {
  const ran: PluginEvent[] = [];
  const worker: PluginWorkerPort = {
    open: async (envelope) =>
      envelope === "good" ? { token: TOKEN, expiresAt: new Date("2026-12-09T12:10:00Z") } : "refused",
    check: async (token) => (token === TOKEN ? "ok" : "refused"),
    schedule: async () => 2,
    runEvent: async (event) => {
      ran.push(event);
      return { ok: true, value: null };
    },
    ...overrides,
  };
  return { worker, ran };
}

const post = async (worker: PluginWorkerPort | undefined, path: string, body?: unknown, token?: string) => {
  const response = await internalApi(testDeps({ pluginWorker: worker })).handle(
    new Request(`http://backend/internal/plugin-worker/${path}`, {
      method: "POST",
      headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
  const json = (await response.json()) as Record<string, unknown>;
  return { status: response.status, body: response.status === 200 ? json : json.code };
};

describe("plugin worker routes", () => {
  test("a good envelope opens a session; a refused one, a store down and no worker are each their answer", async () => {
    const { worker } = port();
    expect(await post(worker, "session", { envelope: "good" })).toEqual({
      status: 200,
      body: { token: TOKEN, expiresAt: "2026-12-09T12:10:00.000Z" },
    });
    expect(await post(worker, "session", { envelope: "bad" })).toEqual({ status: 401, body: "worker_refused" });
    const down = port({ open: async () => "unavailable" }).worker;
    expect(await post(down, "session", { envelope: "good" })).toEqual({
      status: 503,
      body: "plugin_worker_unavailable",
    });
    expect(await post(undefined, "session", { envelope: "good" })).toEqual({ status: 503, body: "plugin_worker_off" });
  });

  test("schedule and run need the worker's live token", async () => {
    const { worker, ran } = port();
    for (const path of ["schedule", "run"]) {
      expect(await post(worker, path, EVENT)).toEqual({ status: 401, body: "worker_refused" });
      expect(await post(worker, path, EVENT, "U".repeat(43))).toEqual({ status: 401, body: "worker_refused" });
      expect(await post(undefined, path, EVENT, TOKEN)).toEqual({ status: 503, body: "plugin_worker_off" });
      const down = port({ check: async () => "unavailable" }).worker;
      expect(await post(down, path, EVENT, TOKEN)).toEqual({ status: 503, body: "plugin_worker_unavailable" });
    }
    expect(ran).toEqual([]);
  });

  test("schedule answers how many it queued, and 503 when it could not", async () => {
    expect(await post(port().worker, "schedule", undefined, TOKEN)).toEqual({ status: 200, body: { queued: 2 } });
    const failing = port({ schedule: () => Promise.reject(new Error("down")) }).worker;
    expect(await post(failing, "schedule", undefined, TOKEN)).toEqual({
      status: 503,
      body: "plugin_worker_unavailable",
    });
  });

  test("run passes the event on and answers its outcome; a throw is unavailable; bad fields are refused", async () => {
    const { worker, ran } = port();
    expect(await post(worker, "run", EVENT, TOKEN)).toEqual({
      status: 200,
      body: { outcome: { ok: true, value: null } },
    });
    expect(ran).toEqual([EVENT as PluginEvent]);
    const gone = port({ runEvent: async () => null }).worker;
    expect(await post(gone, "run", EVENT, TOKEN)).toEqual({ status: 200, body: { outcome: null } });
    const failing = port({ runEvent: () => Promise.reject(new Error("down")) }).worker;
    expect(await post(failing, "run", EVENT, TOKEN)).toEqual({
      status: 200,
      body: { outcome: { ok: false, error: "unavailable" } },
    });
    for (const bad of [{ did: "not-a-did" }, { event: "sh.unset.plugin.profile.read" }, { plugin: "Bad" }]) {
      expect((await post(worker, "run", { ...EVENT, ...bad }, TOKEN)).status).toBe(422);
    }
    expect(ran).toHaveLength(1);
  });
});
