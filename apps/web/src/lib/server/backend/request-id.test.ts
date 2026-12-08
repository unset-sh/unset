import { describe, expect, test } from "vitest";
import { createBackendClient } from "./client.ts";

const ID = "0f8e2b9c-4d1a-4e6f-9a3b-7c5d1e2f3a4b";

function recording() {
  const seen: Headers[] = [];
  const fetcher = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(new Headers(input instanceof Request ? input.headers : init?.headers));
      return Response.json({ status: "ok" });
    },
    { preconnect: () => undefined },
  ) as typeof fetch;
  return { fetcher, seen };
}

describe("backend calls carry web's request id", () => {
  test("the current request's id goes in x-request-id", async () => {
    const { fetcher, seen } = recording();
    const client = createBackendClient({ url: "http://backend.test", fetcher, requestId: () => ID });
    await client.fetcher("http://backend.test/health", { headers: { authorization: "Bearer t" } });
    expect(seen[0]?.get("x-request-id")).toBe(ID);
    expect(seen[0]?.get("authorization")).toBe("Bearer t");
  });

  test("no request, or a malformed id, sends no header", async () => {
    const { fetcher, seen } = recording();
    for (const id of [undefined, "alice@example.com"]) {
      const client = createBackendClient({ url: "http://backend.test", fetcher, requestId: () => id });
      await client.fetcher("http://backend.test/health");
    }
    expect(seen.map((headers) => headers.has("x-request-id"))).toEqual([false, false]);
  });
});
