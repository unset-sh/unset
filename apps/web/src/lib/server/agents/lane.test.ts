// The agents' lane: only its paths and methods, a capped body and the address limit before backend, and a backend
// that cannot be reached is unavailable.
import { describe, expect, test } from "vitest";
import type { Limiter } from "../http/limits/shared-limit.ts";
import { createAgentLane } from "./lane.ts";

const allow: Limiter = { consume: async () => ({ ok: true }), sweep: () => undefined };
const deny: Limiter = { consume: async () => ({ ok: false, retryAfterS: 7 }), sweep: () => undefined };

function lane(
  limiter = allow,
  forward = async (request: Request) => new Response(`passed ${request.method}`),
  deadlineMs = 1_000,
) {
  return createAgentLane({ forward, limiter, clientIp: () => null, deadlineMs });
}

const REQ_ID = "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const call = (path: string, init?: RequestInit) => new Request(`https://unset.test${path}`, init);

describe("the agents' lane", () => {
  test("passes a token request and an MCP call on to backend", async () => {
    const token = await lane()(
      call("/api/auth/oauth2/token", { method: "POST", body: "grant_type=x" }),
      undefined,
      REQ_ID,
    );
    expect(await token.text()).toBe("passed POST");
    const meta = await lane()(call("/.well-known/oauth-protected-resource/mcp"), undefined, REQ_ID);
    expect(await meta.text()).toBe("passed GET");
  });

  test("refuses a method its path does not answer, naming the one it does", async () => {
    const answer = await lane()(call("/mcp"), undefined, REQ_ID);
    expect(answer.status).toBe(405);
    expect(answer.headers.get("allow")).toBe("POST");
  });

  test("refuses any other path", async () => {
    expect((await lane()(call("/api/auth/oauth2/consent", { method: "POST" }), undefined, REQ_ID)).status).toBe(404);
  });

  test("refuses a body over the cap before backend", async () => {
    const big = call("/mcp", { method: "POST", headers: { "content-length": String(65 * 1024) }, body: "{}" });
    expect((await lane()(big, undefined, REQ_ID)).status).toBe(413);
  });

  test("an address over its limit waits", async () => {
    const answer = await lane(deny)(call("/mcp", { method: "POST", body: "{}" }), undefined, REQ_ID);
    expect(answer.status).toBe(429);
    expect(answer.headers.get("retry-after")).toBe("7");
  });

  test("a space host's notices never spend what agents may ask, nor the other way round", async () => {
    const asked: string[] = [];
    const counting: Limiter = {
      consume: async (policy) => {
        asked.push(policy);
        return { ok: true };
      },
      sweep: () => undefined,
    };
    for (const path of [
      "/xrpc/com.atproto.space.notifySpaceUpdate",
      "/xrpc/com.atproto.space.confirmRegistration",
      "/mcp",
      "/api/auth/oauth2/token",
    ])
      await lane(counting)(call(path, { method: "POST", body: "{}" }), undefined, REQ_ID);
    expect(asked).toEqual(["spaceNotices", "spaceNotices", "agents", "agentClients"]);
  });

  test("the deadline counts from the address limit, so a limiter that never answers holds no agent", async () => {
    const silent: Limiter = { consume: () => new Promise(() => undefined), sweep: () => undefined };
    const answer = await lane(silent, undefined, 20)(call("/mcp", { method: "POST", body: "{}" }), undefined, REQ_ID);
    expect(answer.status).toBe(503);
  });

  test("a backend that cannot be reached is unavailable", async () => {
    const down = lane(allow, async () => {
      throw new TypeError("fetch failed");
    });
    expect((await down(call("/mcp", { method: "POST", body: "{}" }), undefined, REQ_ID)).status).toBe(503);
  });
});
