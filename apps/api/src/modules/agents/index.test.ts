import { describe, expect, test } from "bun:test";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import { internalApi } from "../../app.ts";
import { testDeps } from "../../app-tests/test-deps/index.ts";

describe("the caller's agents", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  const routes = [
    ["GET", "/me/agents"],
    ["DELETE", "/me/agents/client-1"],
  ] as const;
  const send = (app: ReturnType<typeof internalApi>, [method, path]: (typeof routes)[number]) =>
    app.handle(new Request(`http://backend${path}`, { method }));

  test("allowing an agent takes an active member; refusing one does not", async () => {
    const answers: boolean[] = [];
    const base = testDeps({ sessions: { current: async () => ({ did: ME, expiresAt: new Date() }) } });
    const answer = (accept: boolean, update: "allow" | "deny" | "unavailable") =>
      internalApi({
        ...base,
        authorizer: { may: async (_principal, action) => (action === "update" ? update : "allow") },
        agents: {
          ...base.agents,
          consent: async (_headers, _query, accepted) => {
            answers.push(accepted);
            return { ok: true, url: "https://agent.example/back" };
          },
        },
      }).handle(
        new Request("http://backend/me/agent-consents", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ oauth_query: "a=b", accept }),
        }),
      );
    expect((await answer(true, "deny")).status).toBe(403);
    expect((await answer(true, "unavailable")).status).toBe(503);
    expect(answers).toEqual([]);
    expect((await answer(false, "deny")).status).toBe(200);
    expect((await answer(true, "allow")).status).toBe(200);
    expect(answers).toEqual([false, true]);
  });

  test("passes the caller's headers and the client id on, and maps each outcome", async () => {
    const seen: string[] = [];
    const base = testDeps({
      sessions: { current: async () => ({ did: ME, expiresAt: new Date() }) },
      authorizer: { may: async () => "allow" as const },
    });
    const app = (outcome: "ok" | "not_found" | "no_session") =>
      internalApi({
        ...base,
        agents: {
          ...base.agents,
          list: async () => ({
            ok: true,
            agents: [
              {
                clientId: "client-1",
                name: "Agent",
                scopes: ["profile.read"],
                connectedAt: "2026-12-14T00:00:00.000Z",
              },
            ],
          }),
          disconnect: async (_headers, clientId) => {
            seen.push(clientId);
            return outcome;
          },
        },
      });
    const listed = await send(app("ok"), routes[0]);
    expect(await listed.json()).toEqual({
      data: [
        {
          clientId: "client-1",
          name: "Agent",
          scopes: ["profile.read"],
          connectedAt: "2026-12-14T00:00:00.000Z",
        },
      ],
    });
    expect((await send(app("ok"), routes[1])).status).toBe(204);
    expect((await send(app("not_found"), routes[1])).status).toBe(404);
    expect((await send(app("no_session"), routes[1])).status).toBe(401);
    expect(seen).toEqual(["client-1", "client-1", "client-1"]);
    // Every id a client can have, as web encodes it, reaches the store as it is stored.
    const ids = [
      "https://agent.example/c.json",
      "https://agent.example/a%2Fb.json",
      "https://agent.example/a%5Cb?c=%252F+d",
    ];
    for (const id of ids) {
      const path = `http://backend/me/agents/${encodeURIComponent(id)}`;
      expect((await app("ok").handle(new Request(path, { method: "DELETE" }))).status).toBe(204);
    }
    expect(seen.slice(3)).toEqual(ids);
    const malformed = await app("ok").handle(new Request("http://backend/me/agents/%zz", { method: "DELETE" }));
    expect(malformed.status).toBe(404);
  });
});
