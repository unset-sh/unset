import { describe, expect, test } from "bun:test";
import { createLogger } from "../../shared/log/index.ts";
import { createWorkerApiClient } from "./api-client.ts";

const key = ((await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"])) as CryptoKeyPair).privateKey;
/** The fake API's n-th token, of a real token's form. */
const tok = (n: number) => `${"t".repeat(42)}${n}`;
const ID = "1765281600000-0";

/** A fake API: each session is the next token; `valid` says which tokens schedule and run accept. */
function fakeApi(valid: (token: string) => boolean, expiresInMs = 600_000, now = () => Date.now()) {
  const calls: { path: string; auth: string | null; body: unknown }[] = [];
  let issued = 0;
  const fetcher = (async (input: URL | string | Request, init?: RequestInit) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const auth = new Headers(init?.headers).get("authorization");
    calls.push({ path, auth, body: JSON.parse(init?.body as string) });
    if (path === "/internal/plugin-worker/session") {
      issued += 1;
      return Response.json({ token: tok(issued), expiresAt: new Date(now() + expiresInMs).toISOString() });
    }
    if (!valid(auth?.replace("Bearer ", "") ?? "")) return Response.json({ code: "worker_refused" }, { status: 401 });
    if (path === "/internal/plugin-worker/schedule") return Response.json({ queued: 3 });
    if (JSON.stringify(calls.at(-1)?.body) === JSON.stringify({ id: "gone" }))
      return Response.json({ code: "event_not_pending" }, { status: 409 });
    return Response.json({ outcome: { ok: true } });
  }) as typeof fetch;
  return { calls, fetcher };
}

describe("the plugin worker's API client", () => {
  test("opens one session and reuses its token", async () => {
    const { calls, fetcher } = fakeApi(() => true);
    const api = createWorkerApiClient({ origin: "http://api:8080", key, fetcher });
    expect(await api.schedule()).toBe(3);
    expect(await api.runEvent(ID)).toEqual({ ok: true });
    expect(calls.at(-1)?.body).toEqual({ id: ID });
    expect(calls.map((c) => [c.path, c.auth])).toEqual([
      ["/internal/plugin-worker/session", null],
      ["/internal/plugin-worker/schedule", `Bearer ${tok(1)}`],
      ["/internal/plugin-worker/run", `Bearer ${tok(1)}`],
    ]);
  });

  test("an event the queue no longer holds is nothing to run, so the worker finishes it", async () => {
    const { fetcher } = fakeApi(() => true);
    const api = createWorkerApiClient({ origin: "http://api:8080", key, fetcher });
    expect(await api.runEvent("gone")).toBeNull();
  });

  test("a refused session is logged as such, without the token", async () => {
    const lines: string[] = [];
    const log = createLogger({ service: "test", commit: "test", env: "test", write: (l) => lines.push(l) });
    const fetcher = (async () => Response.json({ code: "worker_refused" }, { status: 401 })) as unknown as typeof fetch;
    const api = createWorkerApiClient({ origin: "http://api:8080", key, fetcher, log });
    await expect(api.schedule()).rejects.toThrow();
    expect(lines.map((l) => (JSON.parse(l) as { event: string }).event)).toEqual(["plugin.worker_session_refused"]);
  });

  test("a 401 opens a new session and tries once more", async () => {
    const { calls, fetcher } = fakeApi((token) => token !== tok(1));
    const api = createWorkerApiClient({ origin: "http://api:8080", key, fetcher });
    expect(await api.schedule()).toBe(3);
    expect(calls.map((c) => c.auth)).toEqual([null, `Bearer ${tok(1)}`, null, `Bearer ${tok(2)}`]);
  });

  test("a refusal after a fresh session throws rather than loop", async () => {
    const { calls, fetcher } = fakeApi(() => false);
    const api = createWorkerApiClient({ origin: "http://api:8080", key, fetcher });
    await expect(api.schedule()).rejects.toThrow();
    expect(calls).toHaveLength(4);
  });

  test("a session near its end is renewed before it is used", async () => {
    let now = Date.parse("2026-12-09T12:00:00Z");
    const { calls, fetcher } = fakeApi(
      () => true,
      600_000,
      () => now,
    );
    const api = createWorkerApiClient({ origin: "http://api:8080", key, fetcher, now: () => now });
    await api.schedule();
    now += 9.5 * 60_000;
    await api.schedule();
    expect(calls.map((c) => c.auth)).toEqual([null, `Bearer ${tok(1)}`, null, `Bearer ${tok(2)}`]);
  });

  test("concurrent calls share one session", async () => {
    const { calls, fetcher } = fakeApi(() => true);
    const api = createWorkerApiClient({ origin: "http://api:8080", key, fetcher });
    await Promise.all([api.runEvent(ID), api.runEvent(ID), api.runEvent(ID)]);
    expect(calls.filter((c) => c.path.endsWith("/session"))).toHaveLength(1);
  });
});
