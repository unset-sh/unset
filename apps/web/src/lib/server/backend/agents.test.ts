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

const REQ_ID = "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const deadline = () => AbortSignal.timeout(1_000);

describe("an agent's protocol call", () => {
  test("keeps its protocol headers and drops the cookie, both ways, and carries the request's id", async () => {
    const { sent, client } = recording(
      () =>
        new Response("{}", {
          headers: { "content-type": "application/json", "set-cookie": "a=b", "www-authenticate": "Bearer" },
        }),
    );
    const request = new Request("https://unset.test/mcp?x=1", {
      method: "POST",
      headers: {
        authorization: "Bearer t",
        cookie: "__Host-sid=secret",
        "mcp-protocol-version": "2025-06-18",
        "x-request-id": "00000000-0000-4000-8000-000000000000",
      },
      body: "{}",
    });
    const answer = await createAgentForwarder(client)(request, deadline(), REQ_ID);
    expect(sent[0]?.headers.get("x-request-id")).toBe(REQ_ID);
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

describe("connected agents", () => {
  test("lists with the member's session and disconnects by client id", async () => {
    const agent = {
      clientId: "https://agent.example/c.json",
      scopes: ["profile.read"],
      connectedAt: "2026-12-14T00:00:00.000Z",
    };
    const { sent, client } = recording(() => Response.json({ data: [agent] }));
    expect(await createAgents(client).agents("s".repeat(32), deadline())).toEqual({ ok: true, agents: [agent] });
    expect(sent[0]?.url).toBe("http://backend/me/agents");
    const gone = recording(() => new Response(null, { status: 204 }));
    expect(await createAgents(gone.client).disconnectAgent("s".repeat(32), agent.clientId, deadline())).toEqual({
      ok: true,
    });
    expect(gone.sent[0]?.method).toBe("DELETE");
    expect(gone.sent[0]?.url).toBe(`http://backend/me/agents/${encodeURIComponent(agent.clientId)}`);
  });

  test("an agent already gone is agents.not_found", async () => {
    const { client } = recording(() =>
      Response.json(
        {
          type: "about:blank",
          title: "Not Found",
          status: 404,
          code: "not_found",
        },
        {
          status: 404,
          headers: { "content-type": "application/problem+json" },
        },
      ),
    );
    expect(await createAgents(client).disconnectAgent("s".repeat(32), "c", deadline())).toEqual({
      ok: false,
      code: "agents.not_found",
    });
  });
});
