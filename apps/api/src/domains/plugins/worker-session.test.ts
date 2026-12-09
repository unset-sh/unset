import { describe, expect, test } from "bun:test";
import {
  createWorkerSessions,
  WORKER_SCOPE,
  WORKER_TOKEN_TTL_MS,
  type ReadWorkerEnvelope,
  type WorkerTokenStore,
} from "./worker-session.ts";

const NOW = Date.parse("2026-12-09T12:00:00.000Z");

function memoryStore(now: () => number) {
  const burnt = new Map<string, number>();
  const tokens = new Map<string, { scope: string; until: number }>();
  const store: WorkerTokenStore = {
    async burn(jti, ttlMs) {
      if ((burnt.get(jti) ?? 0) > now()) return false;
      burnt.set(jti, now() + ttlMs);
      return true;
    },
    async put(hash, scope, ttlMs) {
      tokens.set(hash, { scope, until: now() + ttlMs });
    },
    async scopeOf(hash) {
      const held = tokens.get(hash);
      return held !== undefined && held.until > now() ? held.scope : null;
    },
  };
  return { store, tokens };
}

const down: WorkerTokenStore = {
  burn: () => Promise.reject(new Error("valkey down")),
  put: () => Promise.reject(new Error("valkey down")),
  scopeOf: () => Promise.reject(new Error("valkey down")),
};

/** Accepts the envelope "good-<jti>" as that jti, living 60 s; anything else is refused. */
const read: ReadWorkerEnvelope = async (envelope) =>
  envelope.startsWith("good-") ? { jti: envelope.slice(5), exp: Math.floor(NOW / 1000) + 60 } : null;

describe("plugin worker sessions", () => {
  test("an accepted envelope opens a 10-minute token kept only as its SHA-256", async () => {
    let now = NOW;
    const { store, tokens } = memoryStore(() => now);
    const sessions = createWorkerSessions({ read, store, now: () => now });
    const opened = await sessions.open("good-aaaaaaaaaaaaaaaa");
    if (typeof opened === "string") throw new Error(opened);
    expect(opened.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(opened.expiresAt.getTime()).toBe(NOW + WORKER_TOKEN_TTL_MS);
    expect([...tokens.keys()]).toEqual([new Bun.CryptoHasher("sha256").update(opened.token).digest("hex")]);
    expect([...tokens.values()][0]?.scope).toBe(WORKER_SCOPE);
    expect(await sessions.check(opened.token)).toBe("ok");
    now = NOW + WORKER_TOKEN_TTL_MS;
    expect(await sessions.check(opened.token)).toBe("refused");
  });

  test("a refused envelope or a replayed jti opens nothing", async () => {
    const { store, tokens } = memoryStore(() => NOW);
    const sessions = createWorkerSessions({ read, store, now: () => NOW });
    expect(await sessions.open("bad")).toBe("refused");
    expect(typeof (await sessions.open("good-bbbbbbbbbbbbbbbb"))).toBe("object");
    expect(await sessions.open("good-bbbbbbbbbbbbbbbb")).toBe("refused");
    expect(tokens.size).toBe(1);
  });

  test("an unknown token or one of another scope is refused", async () => {
    const { store } = memoryStore(() => NOW);
    const sessions = createWorkerSessions({ read, store, now: () => NOW });
    expect(await sessions.check("A".repeat(43))).toBe("refused");
    const other = "B".repeat(43);
    await store.put(new Bun.CryptoHasher("sha256").update(other).digest("hex"), "something-else", 60_000);
    expect(await sessions.check(other)).toBe("refused");
  });

  test("a store that cannot answer is unavailable, never an open door", async () => {
    const sessions = createWorkerSessions({ read, store: down, now: () => NOW });
    expect(await sessions.open("good-cccccccccccccccc")).toBe("unavailable");
    expect(await sessions.check("A".repeat(43))).toBe("unavailable");
    // A refused envelope is refused before the store is asked.
    expect(await sessions.open("bad")).toBe("refused");
  });
});
