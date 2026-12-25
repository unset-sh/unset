import { describe, expect, test } from "bun:test";
import { readiness } from "../libs/testing/index.ts";
import { testApp } from "./test-deps/app.ts";
import { isReady } from "../shared/http/health/service.ts";

const up = async () => true;
const down = async () => false;

describe("GET /health", () => {
  test("answers 200 ok when ready", async () => {
    const response = await testApp(readiness(true)).handle(new Request("http://backend/health"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
  });

  test("answers 503 unavailable when not ready", async () => {
    const response = await testApp(readiness(false)).handle(new Request("http://backend/health"));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: "unavailable" });
  });
});

describe("isReady", () => {
  const all = {
    db: { ready: up },
    authDatabase: { ready: up },
    valkey: { ready: up },
  };

  test("is true only when every client answers", async () => {
    expect(await isReady(all)).toBe(true);
    expect(await isReady({ ...all, db: { ready: down } })).toBe(false);
    expect(await isReady({ ...all, authDatabase: { ready: down } })).toBe(false);
    expect(await isReady({ ...all, valkey: { ready: down } })).toBe(false);
  });

  test("a client that throws, or is not heard in time, is not ready", async () => {
    const thrown = () => {
      throw new Error("down");
    };
    const stalled = () => new Promise<boolean>(() => undefined);
    for (const client of ["db", "authDatabase", "valkey"] as const)
      for (const ready of [thrown, () => Promise.reject(new Error("down")), stalled])
        expect(await isReady({ ...all, [client]: { ready } }, 20)).toBe(false);
  });
});
