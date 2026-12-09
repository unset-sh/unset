import { describe, expect, test } from "bun:test";
import { createWorkerApiClient } from "./api-client.ts";

const key = ((await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"])) as CryptoKeyPair).privateKey;
const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
/** The fake API's n-th token, of a real token's form. */
const tok = (n: number) => `${"t".repeat(42)}${n}`;
const event = { did: DID as never, plugin: "hello", event: "sh.unset.plugin.event.hourly" as const, input: {} };

/** A fake API: each session is the next token; `valid` says which tokens schedule and run accept. */
function fakeApi(valid: (token: string) => boolean, expiresInMs = 600_000, now = () => Date.now()) {
  const calls: { path: string; auth: string | null }[] = [];
  let issued = 0;
  const fetcher = (async (input: URL | string | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    const auth = new Headers(init?.headers).get("authorization");
    calls.push({ path, auth });
    if (path === "/internal/plugin-worker/session") {
      issued += 1;
      return Response.json({ token: tok(issued), expiresAt: new Date(now() + expiresInMs).toISOString() });
    }
    if (!valid(auth?.replace("Bearer ", "") ?? "")) return Response.json({ code: "worker_refused" }, { status: 401 });
    if (path === "/internal/plugin-worker/schedule") return Response.json({ queued: 3 });
    return Response.json({ outcome: { ok: true, value: null } });
  }) as typeof fetch;
  return { calls, fetcher };
}

describe("the plugin worker's API client", () => {
  test("opens one session and reuses its token", async () => {
    const { calls, fetcher } = fakeApi(() => true);
    const api = createWorkerApiClient({ origin: "http://api:8080", key, fetcher });
    expect(await api.schedule()).toBe(3);
    expect(await api.runEvent(event)).toEqual({ ok: true, value: null });
    expect(calls.map((c) => [c.path, c.auth])).toEqual([
      ["/internal/plugin-worker/session", null],
      ["/internal/plugin-worker/schedule", `Bearer ${tok(1)}`],
      ["/internal/plugin-worker/run", `Bearer ${tok(1)}`],
    ]);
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
    await Promise.all([api.runEvent(event), api.runEvent(event), api.runEvent(event)]);
    expect(calls.filter((c) => c.path.endsWith("/session"))).toHaveLength(1);
  });
});
