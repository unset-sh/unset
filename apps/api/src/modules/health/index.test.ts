import { describe, expect, test } from "bun:test";
import { internalApi } from "../../server/http/internal-api.ts";
import { testDeps } from "../../server/http/test-deps/index.ts";
import { get } from "../../server/http/test-deps/requests.ts";

describe("GET /health", () => {
  test("answers 200 ok when ready", async () => {
    const response = await get(internalApi(testDeps({ ready: async () => true })), "/health");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
  });

  test("answers 503 unavailable when not ready", async () => {
    const response = await get(internalApi(testDeps({ ready: async () => false })), "/health");
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: "unavailable" });
  });
});
