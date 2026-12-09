// The agents' backend calls: a protocol call reaches backend with its protocol headers and never the browser's
// cookie, and authorize carries the member's session only as a bearer.
import { describe, expect, test } from "vitest";
import { createAgentForwarder, createAgents } from "./agents.ts";
import { createBackendClient } from "./client.ts";

function recording(answer: () => Response) {
  const sent: Request[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push(new Request(input, init));
    return answer();
  }) as typeof fetch;
  return { sent, client: createBackendClient({ url: "http://backend", fetcher }) };
}

const deadline = () => AbortSignal.timeout(1_000);

describe("an agent's protocol call", () => {
  test("keeps its protocol headers and drops the cookie, both ways", async () => {
    const { sent, client } = recording(
      () =>
        new Response("{}", {
          headers: { "content-type": "application/json", "set-cookie": "a=b", "www-authenticate": "Bearer" },
        }),
    );
    const request = new Request("https://unset.test/mcp?x=1", {
      method: "POST",
      headers: { authorization: "Bearer t", cookie: "__Host-sid=secret", "mcp-protocol-version": "2025-06-18" },
      body: "{}",
    });
    const answer = await createAgentForwarder(client)(request, deadline());
    expect(sent[0]?.url).toBe("http://backend/mcp?x=1");
    expect(sent[0]?.headers.get("cookie")).toBeNull();
    expect(sent[0]?.headers.get("authorization")).toBe("Bearer t");
    expect(sent[0]?.headers.get("mcp-protocol-version")).toBe("2025-06-18");
    expect(answer.headers.get("set-cookie")).toBeNull();
    expect(answer.headers.get("www-authenticate")).toBe("Bearer");
  });
});

describe("authorize", () => {
  test("a member's session goes as a bearer, and the redirect is the answer", async () => {
    const { sent, client } = recording(
      () => new Response(null, { status: 302, headers: { location: "/connect?a=1" } }),
    );
    const answer = await createAgents(client).agentAuthorize("s".repeat(32), deadline(), "?client_id=c");
    expect(answer).toEqual({ ok: true, location: "/connect?a=1" });
    expect(sent[0]?.url).toBe("http://backend/api/auth/oauth2/authorize?client_id=c");
    expect(sent[0]?.headers.get("authorization")).toBe(`Bearer ${"s".repeat(32)}`);
  });

  test("a visitor sends no authorization, and an answer that is not a redirect is a refusal", async () => {
    const { sent, client } = recording(() => new Response("{}", { status: 400 }));
    expect(await createAgents(client).agentAuthorize(undefined, deadline(), "")).toEqual({
      ok: false,
      code: "agents.expired",
    });
    expect(sent[0]?.headers.get("authorization")).toBeNull();
  });
});
