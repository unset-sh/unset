// The graph routes: the caller's own side, a request to an account with no inbox, and the inbox with names.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../domains/identity/index.ts";
import { internalApi } from "../../server/internal-api.ts";
import { testDeps, WEB_ORIGIN } from "../../server/test-deps.ts";

const ME = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const OTHER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
const signedIn = { current: async () => ({ did: ME, expiresAt: new Date() }) };
const allowed = { may: async () => "allow" as const };
const send = (method: string, path: string) =>
  new Request(`http://backend${path}`, { method, headers: { cookie: "s=1", origin: WEB_ORIGIN } });

describe("graph routes", () => {
  test("asking an account that has no inbox yet is inbox_missing", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        graph: { ask: async () => ({ ok: false, failure: "inbox_missing" }) } as never,
      }),
    );
    const response = await app.handle(send("PUT", `/users/${OTHER}/follow`));
    expect(response.status).toBe(409);
  });

  test("the inbox names each asker from their public profile", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        graph: {
          inbox: async () => ({
            ok: true,
            value: { requests: [{ did: OTHER, kind: "follow", createdAt: "2026-12-02T00:00:00Z" }], notices: [] },
          }),
        } as never,
        publicProfiles: {
          read: async () => ({
            ok: true,
            profile: { did: OTHER, handle: "b.test", displayName: "Bea" },
            cards: [],
            visibility: "public",
          }),
        },
      }),
    );
    const response = await app.handle(new Request("http://backend/me/inbox"));
    expect(await response.json()).toEqual({
      requests: [
        { did: OTHER, handle: "b.test", displayName: "Bea", kind: "follow", createdAt: "2026-12-02T00:00:00Z" },
      ],
      notices: [],
    });
  });
});
