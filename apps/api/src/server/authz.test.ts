// The authz macros keep the fail-closed order every guarded route shares: no session, then unavailable, then deny.
import { describe, expect, test } from "bun:test";
import { Elysia } from "elysia";
import type { Authorizer, Decision } from "../domains/authz/index.ts";
import type { Did } from "../domains/identity/index.ts";
import { authz } from "./authz.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const session = { did: DID, expiresAt: new Date(0) };

function authorizer(decision: Decision, asked: unknown[] = []): Authorizer {
  return {
    may: async (principal, action, resource) => {
      asked.push([principal, action, resource]);
      return decision;
    },
    ready: async () => true,
  };
}

/** One route behind each macro, answering the session's DID. */
const app = (current: typeof session | null, decide: Authorizer) =>
  new Elysia()
    .use(authz({ sessions: { current: async () => current }, authorizer: decide }))
    .get("/caller", { caller: true }, ({ session }) => session.did)
    .get("/account", { authz: { resource: "account", action: "read_notifications" } }, ({ session }) => session.did);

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
    expect(await answer(app(session, authorizer("deny")), "/caller")).toEqual({ status: 200, body: DID });
  });
});
