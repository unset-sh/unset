// What the routes rely on Elysia for, tested through the real macros and schema helpers, so that an upgrade that
// changes it fails here by name. Elysia 2 is a release candidate, and advisory ranges written for 1.x say nothing
// about it: each case below is one way a 1.x advisory let a request past a guard or a schema
// (github.com/elysiajs/elysia/security/advisories).
import { describe, expect, test } from "bun:test";
import { Elysia, t } from "elysia";
import { authz } from "./route-guards.ts";
import { closed } from "./schema.ts";

const get = (app: { handle(request: Request): Response | Promise<Response> }, path: string) =>
  app.handle(new Request(`http://backend${path}`));

describe("a macro's refusal", () => {
  const guards = authz({
    sessions: { current: async () => null },
    authorizer: { may: async () => "allow", ready: async () => true },
  });

  test("stops a route whose handler is a plain value", async () => {
    const app = new Elysia().use(guards).get("/value", { caller: true }, "private");
    const response = await get(app, "/value");
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain("private");
  });

  test("holds after a macro the route turns off", async () => {
    const app = new Elysia()
      .use(guards)
      .macro({ extra: (on: boolean) => (on ? { detail: { summary: "extra" } } : undefined) })
      .get("/listed-after", { extra: false, caller: true }, () => "private");
    expect((await get(app, "/listed-after")).status).toBe(401);
  });

  test("holds when a guard sets the macro for the routes after it", async () => {
    const app = new Elysia()
      .use(guards)
      .guard({ caller: true })
      .get("/guarded", {}, () => "private");
    expect((await get(app, "/guarded")).status).toBe(401);
  });
});

describe("a schema", () => {
  test("refuses a query number or boolean its schema does not list", async () => {
    const app = new Elysia()
      .get("/const", { query: closed({ size: t.Numeric({ const: 1 }) }) }, ({ query }) => query)
      .get("/enum", { query: closed({ size: t.Numeric({ enum: [1, 2] }) }) }, ({ query }) => query)
      .get("/boolean", { query: closed({ on: t.Boolean({ const: true }) }) }, ({ query }) => query);
    expect((await get(app, "/const?size=1")).status).toBe(200);
    expect((await get(app, "/const?size=5")).status).toBe(422);
    expect((await get(app, "/enum?size=2")).status).toBe(200);
    expect((await get(app, "/enum?size=5")).status).toBe(422);
    expect((await get(app, "/boolean?on=true")).status).toBe(200);
    expect((await get(app, "/boolean?on=false")).status).toBe(422);
  });

  test("keeps an undeclared field from the handler and from the answer", async () => {
    let seen: unknown;
    const app = new Elysia().post(
      "/fields",
      { body: closed({ name: t.String() }), response: closed({ name: t.String() }) },
      ({ body }) => {
        seen = body;
        return { ...body, session: "private" };
      },
    );
    const response = await app.handle(
      new Request("http://backend/fields", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "a", role: "admin" }),
      }),
    );
    expect(seen).toEqual({ name: "a" });
    expect(await response.json()).toEqual({ name: "a" });
  });
});
