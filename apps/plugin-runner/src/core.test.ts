import { afterAll, describe, expect, test } from "bun:test";
import { createCoreClient } from "./core.ts";

const ID = "0f8e2b9c-4d1a-4e6f-9a3b-7c5d1e2f3a4b";
const seen: (string | null)[] = [];
const core = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    seen.push(request.headers.get("x-request-id"));
    return Response.json({ ok: true });
  },
});

afterAll(() => core.stop(true));

describe("calls to Core", () => {
  test("carry the run's request id when it has one", async () => {
    const call = createCoreClient({ url: `http://127.0.0.1:${core.port}` });
    const signal = new AbortController().signal;
    await call("t".repeat(43), { id: 1, operation: "profile.read", input: {} }, signal, ID);
    await call("t".repeat(43), { id: 1, operation: "profile.read", input: {} }, signal);
    expect(seen).toEqual([ID, null]);
  });
});
