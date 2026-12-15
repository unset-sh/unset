import { describe, expect, test } from "bun:test";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import { internalApi } from "../../server/http/internal-api.ts";
import { testDeps } from "../../server/http/test-deps/index.ts";
import { problemOf } from "../../server/http/test-deps/requests.ts";

describe("the caller's agents", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  const routes = [
    ["GET", "/me/agents"],
    ["DELETE", "/me/agents/client-1"],
  ] as const;
  const send = (app: ReturnType<typeof internalApi>, [method, path]: (typeof routes)[number]) =>
    app.handle(new Request(`http://backend${path}`, { method }));

  test("every route asks to manage the caller's own account's security, and a refusal reaches no agent", async () => {
    for (const [decision, status, code] of [
      ["deny", 403, "forbidden"],
      ["unavailable", 503, "authorization_unavailable"],
    ] as const) {
      const asked: unknown[] = [];
      // testDeps' agents.list and agents.disconnect fail the test if called, so reaching one fails here.
      const app = internalApi(
        testDeps({
          sessions: {
            current: async () => ({ did: ME, expiresAt: new Date() }),
          },
          authorizer: {
            may: async (_principal, action, resource) => {
              asked.push({ action, resource });
              return decision;
            },
          },
        }),
      );
      for (const route of routes) {
        const response = await send(app, route);
        expect({
          route,
          status: response.status,
          code: ((await problemOf(response)) as { code: string }).code,
        }).toEqual({ route, status, code });
      }
      expect(asked).toEqual(
        routes.map(() => ({
          action: "manage_security",
          resource: { kind: "account", id: ME },
        })),
      );
    }
  });

  test("without a session, every route is 401 before the authorizer is asked", async () => {
    const asked: unknown[] = [];
    const app = internalApi(
      testDeps({
        sessions: { current: async () => null },
        authorizer: {
          may: async (...args) => (asked.push(args), "allow" as const),
        },
      }),
    );
    for (const route of routes) expect((await send(app, route)).status).toBe(401);
    expect(asked).toEqual([]);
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
    const encoded = await app("ok").handle(
      new Request("http://backend/me/agents/https%3A%2F%2Fagent.example%2Fc.json", { method: "DELETE" }),
    );
    expect(encoded.status).toBe(204);
    expect(seen).toEqual(["client-1", "client-1", "client-1", "https://agent.example/c.json"]);
  });
});
