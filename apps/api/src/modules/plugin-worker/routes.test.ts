import { describe, expect, test } from "bun:test";
import type { PluginEvent } from "../../domains/plugins/events.ts";
import { internalApi } from "../../server/http/internal-api.ts";
import { testDeps } from "../../server/http/test-deps/index.ts";
import { createLogger, type Logger } from "../../shared/log/index.ts";
import type { PluginWorkerPort } from "./contracts.ts";

const TOKEN = "T".repeat(43);
const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
/** The queue's own event, which the API reads by its delivery id; the worker sends the id alone. */
const QUEUED = {
  did: DID,
  plugin: "hello",
  event: "sh.unset.plugin.event.hourly",
  input: { at: "2026-12-09T12:00:00.000Z" },
} as PluginEvent;
const HELD = "1765281600000-0";
const WAITING = "1765281600000-1";
const BODY = { id: HELD };

function port(overrides: Partial<PluginWorkerPort> = {}) {
  const ran: PluginEvent[] = [];
  const worker: PluginWorkerPort = {
    open: async (envelope) =>
      envelope === "good" ? { token: TOKEN, expiresAt: new Date("2026-12-09T12:10:00Z") } : "refused",
    check: async (token) => (token === TOKEN ? "ok" : "refused"),
    schedule: async () => 2,
    held: async (id) => (id === HELD ? QUEUED : id === WAITING ? "not_pending" : "unknown"),
    runEvent: async (event) => {
      ran.push(event);
      return { ok: true, value: { private: "the plugin's answer" } };
    },
    ...overrides,
  };
  return { worker, ran };
}

const post = async (
  worker: PluginWorkerPort | undefined,
  path: string,
  body?: unknown,
  token?: string,
  log?: Logger,
) => {
  const response = await internalApi(testDeps({ pluginWorker: worker }), log).handle(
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
      expect(await post(worker, path, BODY)).toEqual({ status: 401, body: "worker_refused" });
      expect(await post(worker, path, BODY, "U".repeat(43))).toEqual({ status: 401, body: "worker_refused" });
      expect(await post(undefined, path, BODY, TOKEN)).toEqual({ status: 503, body: "plugin_worker_off" });
      const down = port({ check: async () => "unavailable" }).worker;
      expect(await post(down, path, BODY, TOKEN)).toEqual({ status: 503, body: "plugin_worker_unavailable" });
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

  test("run reads the event from the queue, runs it, and answers how it ended without the plugin's answer", async () => {
    const { worker, ran } = port();
    expect(await post(worker, "run", BODY, TOKEN)).toEqual({ status: 200, body: { outcome: { ok: true } } });
    expect(ran).toEqual([QUEUED]);
    const gone = port({ runEvent: async () => null }).worker;
    expect(await post(gone, "run", BODY, TOKEN)).toEqual({ status: 200, body: { outcome: null } });
    const crashed = port({ runEvent: async () => ({ ok: false, error: "crashed" }) }).worker;
    expect(await post(crashed, "run", BODY, TOKEN)).toEqual({
      status: 200,
      body: { outcome: { ok: false, error: "crashed" } },
    });
  });

  test("an id the queue does not hold as handed out runs nothing", async () => {
    const { worker, ran } = port();
    expect(await post(worker, "run", { id: "1-0" }, TOKEN)).toEqual({ status: 404, body: "event_unknown" });
    expect(await post(worker, "run", { id: WAITING }, TOKEN)).toEqual({ status: 409, body: "event_not_pending" });
    for (const id of ["not-an-id", "1-0-0", ""]) expect((await post(worker, "run", { id }, TOKEN)).status).toBe(422);
    expect(ran).toEqual([]);
    // Whatever else the worker sends, the API runs the queue's own event (Elysia drops the unnamed fields).
    await post(worker, "run", { id: HELD, did: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb", plugin: "other", input: 1 }, TOKEN);
    expect(ran).toEqual([QUEUED]);
  });

  test("a delivery the queue no longer holds is logged as gone, without its id", async () => {
    const lines: string[] = [];
    const log = createLogger({ service: "backend", commit: "a".repeat(40), env: "test", write: (l) => lines.push(l) });
    const { worker } = port();
    expect(await post(worker, "run", { id: "4242-0" }, TOKEN, log)).toEqual({ status: 404, body: "event_unknown" });
    expect(await post(worker, "run", { id: WAITING }, TOKEN, log)).toEqual({ status: 409, body: "event_not_pending" });
    const events = lines
      .map((l) => JSON.parse(l) as { level: string; event: string })
      .filter((l) => String(l.event).startsWith("plugin."));
    expect(events.map((l) => [l.level, l.event])).toEqual([["warn", "plugin.event_gone"]]);
    expect(lines.join("")).not.toContain("4242-0");
  });

  test("a queue or run that fails is logged by reason only, never the member or plugin", async () => {
    const lines: string[] = [];
    const log = createLogger({ service: "backend", commit: "a".repeat(40), env: "test", write: (l) => lines.push(l) });
    const queueDown = port({ held: () => Promise.reject(new Error(DID)) }).worker;
    expect(await post(queueDown, "run", BODY, TOKEN, log)).toEqual({ status: 503, body: "plugin_worker_unavailable" });
    const runDown = port({ runEvent: () => Promise.reject(new Error(DID)) }).worker;
    expect(await post(runDown, "run", BODY, TOKEN, log)).toEqual({
      status: 200,
      body: { outcome: { ok: false, error: "unavailable" } },
    });
    const storeDown = port({ check: () => Promise.reject(new Error(DID)) }).worker;
    expect(await post(storeDown, "run", BODY, TOKEN, log)).toEqual({ status: 503, body: "plugin_worker_unavailable" });
    const events = lines
      .map((l) => JSON.parse(l) as { event: string; reason?: string })
      .filter((l) => String(l.event).startsWith("plugin."));
    expect(events.map((l) => [l.event, l.reason])).toEqual([
      ["plugin.worker_run_failed", "queue"],
      ["plugin.worker_run_failed", "run"],
      ["plugin.worker_check_failed", "store"],
    ]);
    expect(lines.join("")).not.toContain(DID);
    expect(lines.join("")).not.toContain("hello");
  });
});
