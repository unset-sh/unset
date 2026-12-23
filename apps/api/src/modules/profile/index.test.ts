import { describe, expect, test } from "bun:test";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import { internalApi } from "../../server/http/internal-api.ts";
import { testDeps } from "../../server/http/test-deps/index.ts";
import { problemOf } from "../../server/http/test-deps/requests.ts";

describe("the caller's profile", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  const OTHER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
  const signedIn = {
    current: async () => ({ did: ME, expiresAt: new Date() }),
  };
  const allowed = { may: async () => "allow" as const };
  const patch = (app: ReturnType<typeof internalApi>, body: unknown) =>
    app.handle(
      new Request("http://backend/me/profile", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );

  test("without a session both are refused, and the profile is never read", async () => {
    const app = internalApi(testDeps({ sessions: { current: async () => null } }));
    expect((await app.handle(new Request("http://backend/me/profile"))).status).toBe(401);
    expect((await patch(app, { displayName: "x", cid: "" })).status).toBe(401);
  });

  test("the profile read is the session's DID, whatever the request names", async () => {
    const asked: Did[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        profiles: {
          get: async (did) => {
            asked.push(did);
            return {
              ok: true,
              profile: {
                did,
                cid: "cid",
                handle: "alice.example.com",
                displayName: "Alice",
              },
            };
          },
          edit: async (did, { displayName }, cid) => {
            asked.push(did);
            return {
              ok: true,
              profile: {
                did,
                cid: `${cid}+`,
                ...(displayName === undefined ? {} : { displayName }),
              },
            };
          },
        },
      }),
    );
    const read = await app.handle(new Request(`http://backend/me/profile?did=${OTHER}`));
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({
      did: ME,
      cid: "cid",
      handle: "alice.example.com",
      displayName: "Alice",
    });
    const written = await patch(app, { displayName: "Ada", cid: "cid", did: OTHER });
    expect(await written.json()).toEqual({ did: ME, cid: "cid+", displayName: "Ada" });
    expect(asked).toEqual([ME, ME]);
  });

  test("each read failure has its status", async () => {
    const cases = [
      ["session_ended", 401],
      ["scope_missing", 403],
      ["failed", 502],
      ["pds_unreachable", 503],
    ] as const;
    for (const [reason, status] of cases) {
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: allowed,
          profiles: { get: async () => ({ ok: false, reason }) },
        }),
      );
      const response = await app.handle(new Request("http://backend/me/profile"));
      expect(response.status).toBe(status);
      expect(((await problemOf(response)) as { code: string }).code).toBe(reason);
    }
  });

  test("a refused field answers 400 naming the field, never its value", async () => {
    for (const [field, code] of [
      ["displayName", "text_invalid"],
      ["description", "text_too_long"],
    ] as const) {
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: allowed,
          profiles: {
            edit: async () => ({
              ok: false,
              reason: "field_refused",
              field,
              code,
            }),
          },
        }),
      );
      const response = await patch(app, { [field]: "x", cid: "" });
      expect(response.status).toBe(400);
      expect(await problemOf(response)).toEqual({
        type: "about:blank",
        title: "Bad Request",
        status: 400,
        code,
        field,
      });
    }
  });

  test("an edit that names no field is refused before anything is read", async () => {
    const app = internalApi(testDeps({ sessions: signedIn, authorizer: allowed }));
    // Nor one that does not name the version it was chosen over.
    for (const body of [{}, { cid: "" }, { displayName: "x" }]) expect((await patch(app, body)).status).toBe(422);
  });

  test("each write failure has its status", async () => {
    const cases = [
      ["session_ended", 401],
      ["scope_missing", 403],
      ["conflict", 409],
      ["failed", 502],
      ["pds_unreachable", 503],
    ] as const;
    for (const [reason, status] of cases) {
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: allowed,
          profiles: { edit: async () => ({ ok: false, reason }) },
        }),
      );
      const response = await patch(app, { displayName: "x", cid: "" });
      expect(response.status).toBe(status);
      expect(((await problemOf(response)) as { code: string }).code).toBe(reason);
    }
  });

  test("both ask the authorizer about the caller's own profile, before the PDS is reached", async () => {
    const asked: unknown[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: {
          may: async (principal, action, resource) => {
            asked.push({ principal, action, resource });
            return "deny";
          },
        },
      }),
    );
    for (const response of [
      await app.handle(new Request(`http://backend/me/profile?did=${OTHER}`)),
      await patch(app, { displayName: "x", cid: "" }),
    ]) {
      expect(response.status).toBe(403);
      expect(((await problemOf(response)) as { code: string }).code).toBe("forbidden");
    }
    const own = { kind: "profile", id: ME };
    expect(asked).toEqual([
      { principal: { kind: "member", did: ME }, action: "read", resource: own },
      {
        principal: { kind: "member", did: ME },
        action: "update",
        resource: own,
      },
    ]);
  });

  test("no decision is a 503, never a read or a write", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: { may: async () => "unavailable" },
      }),
    );
    for (const response of [
      await app.handle(new Request("http://backend/me/profile")),
      await patch(app, { displayName: "x", cid: "" }),
    ]) {
      expect(response.status).toBe(503);
      expect(((await problemOf(response)) as { code: string }).code).toBe("authorization_unavailable");
    }
  });

  test("a display name that is not a string, or past the byte limit's length, never reaches the operation", async () => {
    const app = internalApi(testDeps({ sessions: signedIn }));
    for (const body of [{ displayName: 7 }, {}, { displayName: "a".repeat(641) }]) {
      const response = await patch(app, body);
      expect(response.status).toBe(422);
      expect(((await problemOf(response)) as { code: string }).code).toBe("invalid_request");
    }
  });
});
