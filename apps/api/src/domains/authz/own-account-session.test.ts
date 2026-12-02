// ownAccountSession is the fail-closed order every `/me` account route shares: no session, then unavailable, then deny.
import { describe, expect, test } from "bun:test";
import type { Did } from "../identity/index.ts";
import { type Authorizer, type Decision, ownAccountSession } from "./index.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const session = { did: DID, extra: 1 };
const headers = new Headers();

function authorizer(decision: Decision, asked: unknown[] = []): Authorizer {
  return {
    may: async (principal, action, resource) => {
      asked.push([principal, action, resource]);
      return decision;
    },
    ready: async () => true,
  };
}

describe("ownAccountSession", () => {
  test("no session is refused without asking the authorizer", async () => {
    const asked: unknown[] = [];
    const result = await ownAccountSession(
      { current: async () => null },
      authorizer("allow", asked),
      headers,
      "manage_security",
    );
    expect(result).toBe("no_session");
    expect(asked).toEqual([]);
  });

  test("each decision maps to its answer, and an allow returns the caller's own session", async () => {
    const sessions = { current: async () => session };
    const asked: unknown[] = [];
    expect(await ownAccountSession(sessions, authorizer("allow", asked), headers, "read_notifications")).toBe(session);
    expect(asked).toEqual([[{ kind: "member", did: DID }, "read_notifications", { kind: "account", id: DID }]]);
    expect(await ownAccountSession(sessions, authorizer("deny"), headers, "manage_security")).toBe("forbidden");
    expect(await ownAccountSession(sessions, authorizer("unavailable"), headers, "manage_security")).toBe(
      "authorization_unavailable",
    );
  });
});
