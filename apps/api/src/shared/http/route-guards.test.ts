// The authz macros keep the fail-closed order every guarded route shares: no session, then unavailable, then deny.
// Below them is what the routes rely on Elysia for, tested through the real macros and schema helpers, so that an
// upgrade that changes it fails here by name. Elysia 2 is a release candidate, and advisory ranges written for 1.x say
// nothing about it: each of those cases is one way a 1.x advisory let a request past a guard or a schema
// (github.com/elysiajs/elysia/security/advisories).
import { describe, expect, test } from "bun:test";
import { Elysia, t } from "elysia";
import type { Authorizer, Decision } from "../authz/index.ts";
import type { Did } from "../identity/index.ts";
import { authz } from "./route-guards.ts";
import { closed } from "./schema.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const session = { did: DID, expiresAt: new Date(0) };

function authorizer(decision: Decision, asked: unknown[] = []): Authorizer {
  return {
    may: async (principal, action, resource) => {
      asked.push([principal, action, resource]);
      return decision;
    },
  };
}

/** One route behind each macro, answering the session's DID. */
const app = (current: typeof session | null, decide: Authorizer) =>
  new Elysia()
    .use(authz({ sessions: { current: async () => current }, authorizer: decide }))
    .get("/caller", { caller: true }, ({ session }) => session.did)
    .get("/open", { caller: { whileInactive: "signing in" } }, ({ session }) => session.did)
    .get("/inbox", { authz: { resource: "account", action: "read_notifications" } }, ({ session }) => session.did)
    .get(
      "/account",
      { authz: { resource: "account", action: "read_notifications", whileInactive: "own account" } },
      ({ session }) => session.did,
    )
    .get("/save", { authz: { resource: "profile", action: "update" } }, ({ session }) => session.did);

const answer = async (target: ReturnType<typeof app>, path: string) => {
  const response = await target.handle(new Request(`http://backend${path}`));
  return { status: response.status, body: await response.text() };
};

describe("authz macros", () => {
  test("no session is refused without asking the authorizer", async () => {
    const asked: unknown[] = [];
    const target = app(null, authorizer("allow", asked));
    expect((await answer(target, "/caller")).status).toBe(401);
    expect((await answer(target, "/account")).status).toBe(401);
    expect(asked).toEqual([]);
  });

  test("each decision maps to its answer, and an allow hands the route the caller's own session", async () => {
    const asked: unknown[] = [];
    expect(await answer(app(session, authorizer("allow", asked)), "/account")).toEqual({ status: 200, body: DID });
    expect(asked).toEqual([[{ kind: "member", did: DID }, "read_notifications", { kind: "account", id: DID }]]);
    expect((await answer(app(session, authorizer("deny")), "/account")).status).toBe(403);
    expect((await answer(app(session, authorizer("unavailable")), "/account")).status).toBe(503);
    expect(await answer(app(session, authorizer("deny")), "/open")).toEqual({ status: 200, body: DID });
  });

  test("a route asks for an active member too, unless it says why not", async () => {
    const active = ["update", { kind: "profile", id: DID }];
    const inbox = ["read_notifications", { kind: "account", id: DID }];
    for (const [path, needs] of [
      ["/caller", [active]],
      ["/inbox", [inbox, active]],
      ["/save", [active]],
      ["/account", [inbox]],
      ["/open", []],
    ] as const) {
      const asked: unknown[] = [];
      expect(await answer(app(session, authorizer("allow", asked)), path)).toEqual({ status: 200, body: DID });
      expect({ path, asked }).toEqual({ path, asked: needs.map((need) => [{ kind: "member", did: DID }, ...need]) });
    }
    const inactive: Authorizer = { may: async (_who, action) => (action === "update" ? "deny" : "allow") };
    const unknown: Authorizer = { may: async (_who, action) => (action === "update" ? "unavailable" : "deny") };
    for (const path of ["/caller", "/inbox", "/save"]) {
      expect({ path, status: (await answer(app(session, inactive), path)).status }).toEqual({ path, status: 403 });
      expect({ path, status: (await answer(app(session, unknown), path)).status }).toEqual({ path, status: 503 });
    }
  });
});

const get = (app: { handle(request: Request): Response | Promise<Response> }, path: string) =>
  app.handle(new Request(`http://backend${path}`));

describe("a macro's refusal", () => {
  const guards = authz({
    sessions: { current: async () => null },
    authorizer: { may: async () => "allow" },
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
