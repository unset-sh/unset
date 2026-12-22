// GET /me/trust: an established member, a limited one with the ways and today's use, a review that fails, and a caller
// with no session or whom the authorizer refuses.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../domains/identity/index.ts";
import { internalApi } from "../../server/http/internal-api.ts";
import { testDeps } from "../../server/http/test-deps/index.ts";

const ME = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const signedIn = { current: async () => ({ did: ME, expiresAt: new Date() }) };
const allowed = { may: async () => "allow" as const };
const NONE = {
  strongSignIn: false,
  networkHistory: false,
  friend: false,
  filledPage: false,
};
const get = () => new Request("http://backend/me/trust");

describe("GET /me/trust", () => {
  test("an established member is not limited", async () => {
    const reviewed: string[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        trustStatus: {
          review: async (did) => (reviewed.push(did), { standing: { limited: false }, ways: NONE }),
          used: async () => expect.unreachable(),
        },
      }),
    );
    expect(await (await app.handle(get())).json()).toEqual({ limited: false });
    expect(reviewed).toEqual([ME]);
  });

  test("a limited member sees why, when it lifts, the ways met and today's use", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        trustStatus: {
          review: async () => ({
            standing: {
              limited: true,
              reason: "new",
              liftsAt: new Date("2026-12-17T12:00:00Z"),
            },
            ways: { ...NONE, strongSignIn: true },
          }),
          used: async () => ({ follow: 3, friend: 10, upload: 0 }),
        },
      }),
    );
    expect(await (await app.handle(get())).json()).toEqual({
      limited: true,
      reason: "new",
      liftsAt: "2026-12-17T12:00:00.000Z",
      waysNeeded: 2,
      ways: { ...NONE, strongSignIn: true },
      today: {
        follow: { used: 3, limit: 20 },
        friend: { used: 10, limit: 10 },
        upload: { used: 0, limit: 20 },
      },
    });
  });

  test("use that cannot be read is null, never zero, beside the use that can", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        trustStatus: {
          review: async () => ({ standing: { limited: true, reason: "reported", liftsAt: null }, ways: NONE }),
          used: async () => ({ follow: null, friend: 0, upload: null }),
        },
      }),
    );
    const response = await app.handle(get());
    expect([response.status, ((await response.json()) as { today: unknown }).today]).toEqual([
      200,
      { follow: { used: null, limit: 20 }, friend: { used: 0, limit: 10 }, upload: { used: null, limit: 20 } },
    ]);
  });

  test("a member a report holds has no date the limits lift", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        trustStatus: {
          review: async () => ({
            standing: { limited: true, reason: "reported", liftsAt: null },
            ways: NONE,
          }),
          used: async () => ({ follow: 0, friend: 0, upload: 0 }),
        },
      }),
    );
    const body = (await (await app.handle(get())).json()) as Record<string, unknown>;
    expect([body.reason, "liftsAt" in body]).toEqual(["reported", false]);
  });

  test("a review that cannot be made is trust_unavailable", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        trustStatus: {
          review: async () => {
            throw new Error("down");
          },
          used: async () => expect.unreachable(),
        },
      }),
    );
    const response = await app.handle(get());
    expect([response.status, ((await response.json()) as { code: string }).code]).toEqual([503, "trust_unavailable"]);
  });

  test("no session is no_session, a refusal is forbidden, an unavailable authorizer is 503, and no review is made", async () => {
    const reviewed: string[] = [];
    const trustStatus = {
      review: async (did: Did) => (reviewed.push(did), expect.unreachable()),
      used: async () => expect.unreachable(),
    };
    const none = internalApi(
      testDeps({
        sessions: { current: async () => null },
        authorizer: allowed,
        trustStatus,
      }),
    );
    expect((await none.handle(get())).status).toBe(401);
    const denied = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: { may: async () => "deny" as const },
        trustStatus,
      }),
    );
    expect((await denied.handle(get())).status).toBe(403);
    const down = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: { may: async () => "unavailable" as const },
        trustStatus,
      }),
    );
    expect((await down.handle(get())).status).toBe(503);
    expect(reviewed).toEqual([]);
  });
});
