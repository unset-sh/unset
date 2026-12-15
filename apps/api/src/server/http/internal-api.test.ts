import type { CardRepo } from "../../domains/page/card-repo.ts";
import { describe, expect, test } from "bun:test";
import type { EmailCheck } from "../../domains/identity/email.ts";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import { DEFAULT_STYLE } from "../../domains/profile/style.ts";
import { createCommunityNotices } from "../../domains/communities/notices.ts";
import { type NotificationId, PAGE_LIMIT } from "../../domains/notifications/notifications.ts";
import { createLogger } from "../../shared/log/index.ts";
import { WEBAUTHN_JSON_BYTES } from "../../modules/passkey/model.ts";
import { routeAuthz } from "./route-guards.ts";
import { internalApi } from "./internal-api.ts";
import { MAX_REQUEST_BODY_BYTES, createServer } from "./serve.ts";
import { testDeps, WEB_ORIGIN } from "./test-deps.ts";
import type { OAuthClientMetadata } from "../../modules/session/contracts.ts";
import type { PasskeysPort } from "../../modules/passkey/contracts.ts";

/** A browser nonce: 32 bytes, base64url. */
const NONCE = `${"A".repeat(42)}Q`;
/** A picture upload's body is the picture's bytes; every other body is JSON. */
const PICTURE = new Uint8Array([0xff, 0xd8, 0xff]);
const requestBody = (body: unknown): { headers?: Record<string, string>; body?: Uint8Array | string } =>
  body === undefined
    ? {}
    : body instanceof Uint8Array
      ? { headers: { "content-type": "application/octet-stream" }, body }
      : {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        };
const get = (app: ReturnType<typeof internalApi>, path: string) => app.handle(new Request(`http://backend${path}`));

describe("OAuth client discovery", () => {
  const publicKey = {
    kty: "EC",
    crv: "P-256",
    alg: "ES256",
    kid: "public-test",
    x: "A".repeat(43),
    y: "B".repeat(43),
  } as const;
  const metadata = {
    client_id: "https://unset.example/oauth-client-metadata.json",
    application_type: "web",
    redirect_uris: ["https://unset.example/auth/callback"],
    scope: "atproto",
    response_types: ["code"],
    grant_types: ["authorization_code", "refresh_token"],
    dpop_bound_access_tokens: true,
    token_endpoint_auth_method: "private_key_jwt",
    token_endpoint_auth_signing_alg: "ES256",
    jwks: {
      keys: [publicKey],
    },
  } satisfies OAuthClientMetadata;

  test("public_metadata_needs_no_member_session_or_permission_lookup", async () => {
    const app = internalApi(testDeps({ oauthClientMetadata: () => metadata }));
    const response = await get(app, "/auth/oauth-client-metadata");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toStartWith("application/json");
    expect(await response.json()).toEqual(metadata);
  });

  test("service_did_document_is_public_and_absent_without_a_key", async () => {
    const document = {
      "@context": ["https://www.w3.org/ns/did/v1", "https://w3id.org/security/multikey/v1"],
      id: "did:web:unset.test",
      verificationMethod: [
        {
          id: "did:web:unset.test#atproto",
          type: "Multikey" as const,
          controller: "did:web:unset.test",
          publicKeyMultibase: "zQ3shokFTS3brHcDQrn82RUDfCZESWL1ZdCEJwekUDPQiYBme",
        },
      ],
    };
    const served = await get(
      internalApi(testDeps({ serviceDidDocument: () => document })),
      "/auth/service-did-document",
    );
    expect(served.status).toBe(200);
    expect(await served.json()).toEqual(document);
    expect((await get(internalApi(testDeps()), "/auth/service-did-document")).status).toBe(404);
  });

  test("a response that breaks its schema is 500 failed and is logged without the value", async () => {
    const lines: string[] = [];
    const log = createLogger({
      service: "backend",
      commit: "0".repeat(40),
      env: "test",
      write: (l) => lines.push(l),
    });
    const marker = "not-a-uri";
    const response = await createServer(
      testDeps({
        oauthClientMetadata: () => ({
          ...metadata,
          client_id: marker,
        }),
      }),
      log,
    ).handle(new Request("http://backend/auth/oauth-client-metadata"));
    expect(response.status).toBe(500);
    expect(await problemOf(response)).toEqual({
      type: "about:blank",
      title: "Internal Server Error",
      status: 500,
      code: "failed",
    });
    const schema = lines
      .map(
        (line) =>
          JSON.parse(line) as {
            event?: string;
            route?: string;
            reason?: string;
          },
      )
      .find((line) => line.event === "http.response_schema");
    expect(schema).toMatchObject({
      event: "http.response_schema",
      route: "/auth/oauth-client-metadata",
      reason: "response",
    });
    expect(lines.join("")).not.toContain(marker);
  });

  test("an error no handler catches is logged by kind and request id, and answers 500 failed", async () => {
    const lines: string[] = [];
    const log = createLogger({ service: "backend", commit: "0".repeat(40), env: "test", write: (l) => lines.push(l) });
    const reqId = "0f8e2b9c-4d1a-4e6f-9a3b-7c5d1e2f3a4b";
    const leaked = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
    const response = await createServer(
      testDeps({
        oauthClientMetadata: () => {
          throw new RangeError(leaked);
        },
      }),
      log,
    ).handle(new Request("http://backend/auth/oauth-client-metadata", { headers: { "x-request-id": reqId } }));
    expect(response.status).toBe(500);
    expect(await problemOf(response)).toEqual({
      type: "about:blank",
      title: "Internal Server Error",
      status: 500,
      code: "failed",
    });
    const errors = lines.map((line) => JSON.parse(line) as Record<string, unknown>).filter((l) => l.level === "error");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ event: "error", kind: "RangeError", reqId });
    expect(lines.join("")).not.toContain(leaked);
  });

  test("private_jwk_fields_cannot_cross_the_response_contract", async () => {
    const app = internalApi(
      testDeps({
        oauthClientMetadata: () => ({
          ...metadata,
          jwks: {
            keys: [
              {
                ...publicKey,
                d: "private-marker",
              },
            ],
          },
        }),
      }),
    );
    const response = await get(app, "/auth/oauth-client-metadata");
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain("private-marker");
  });
});

describe("GET /health", () => {
  test("answers 200 ok when ready", async () => {
    const response = await get(internalApi(testDeps({ ready: async () => true })), "/health");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
  });

  test("answers 503 unavailable when not ready", async () => {
    const response = await get(internalApi(testDeps({ ready: async () => false })), "/health");
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: "unavailable" });
  });
});

describe("GET /official-accounts", () => {
  test("lists the official DIDs to anyone, and none when unset", async () => {
    const official = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
    const listed = await get(internalApi(testDeps({ officialAccounts: [official] })), "/official-accounts");
    expect([listed.status, await listed.json()]).toEqual([200, { data: [official] }]);
    expect(await (await get(internalApi(testDeps({})), "/official-accounts")).json()).toEqual({ data: [] });
  });
});

const problemOf = async (response: Response) => {
  expect(response.headers.get("content-type")).toBe("application/problem+json");
  return response.json();
};
const post = (app: { handle: (r: Request) => Promise<Response> }, path: string, body: string, headers = {}) =>
  app.handle(
    new Request(`http://backend${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body,
    }),
  );

describe("every refusal is an RFC 9457 problem document", () => {
  test("a path with no route, through the whole server", async () => {
    const lines: string[] = [];
    const log = createLogger({
      service: "backend",
      commit: "0".repeat(40),
      env: "test",
      write: (l) => lines.push(l),
    });
    const response = await createServer(testDeps(), log).handle(new Request("http://backend/did:plc:abc"));
    expect(response.status).toBe(404);
    expect(await problemOf(response)).toEqual({
      type: "about:blank",
      title: "Not Found",
      status: 404,
      code: "not_found",
    });
  });

  test("a body that is not JSON is 400 invalid_request on a route that parses one", async () => {
    // Sign-in declares a body, so Elysia parses it and a malformed body is ParseError.
    const response = await post(internalApi(testDeps()), "/auth/sign-in/atproto", "{not json");
    expect(response.status).toBe(400);
    expect(await problemOf(response)).toEqual({
      type: "about:blank",
      title: "Bad Request",
      status: 400,
      code: "invalid_request",
    });
  });

  test("malformed JSON on a route with no body schema follows the method", async () => {
    // Elysia parses a body for methods other than GET and HEAD, even when the route declares no body
    // schema, and raises ParseError. GET /health leaves the body unread.
    const app = internalApi(
      testDeps({
        ready: async () => true,
        sessions: { signOut: async () => "ok" },
      }),
    );
    const health = await app.handle(
      new Request("http://backend/health", {
        method: "GET",
        headers: { "content-type": "application/json" },
        body: "{not json",
      }),
    );
    expect(health.status).toBe(200);
    const signOut = await post(app, "/auth/sign-out", "{not json");
    expect(signOut.status).toBe(400);
    expect(await problemOf(signOut)).toEqual({
      type: "about:blank",
      title: "Bad Request",
      status: 400,
      code: "invalid_request",
    });
  });

  test("a body that breaks the schema is 422 and does not echo the input", async () => {
    const response = await post(internalApi(testDeps()), "/auth/sign-in/atproto", JSON.stringify({ handle: 7 }));
    expect(response.status).toBe(422);
    const text = JSON.stringify(await problemOf(response));
    expect(text).toBe(
      JSON.stringify({
        type: "about:blank",
        title: "Unprocessable Content",
        status: 422,
        code: "invalid_request",
      }),
    );
  });

  test("a sign-in without the browser's nonce is 422", async () => {
    const app = internalApi(testDeps());
    for (const body of [
      { handle: "alice.example.com" },
      { handle: "alice.example.com", nonce: "web" },
      { handle: "alice.example.com", nonce: `${NONCE}A` },
      { handle: "alice.example.com", nonce: `${NONCE.slice(1)}=` },
    ]) {
      expect((await post(app, "/auth/sign-in/atproto", JSON.stringify(body))).status).toBe(422);
    }
    const callback = await post(app, "/auth/sign-in/atproto/callback", JSON.stringify({ query: "code=c" }));
    expect(callback.status).toBe(422);
  });

  test("sign-up answers the server's URL, 400 sign_up_closed when closed, and 422 without a nonce", async () => {
    const open = internalApi(
      testDeps({
        sessions: {
          create: async () => ({
            ok: true,
            url: "https://pds.example/oauth/authorize",
          }),
        },
      }),
    );
    const started = await post(open, "/auth/sign-up/atproto", JSON.stringify({ nonce: NONCE }));
    expect(started.status).toBe(200);
    expect(await started.json()).toEqual({
      url: "https://pds.example/oauth/authorize",
    });
    expect((await post(open, "/auth/sign-up/atproto", JSON.stringify({ nonce: "web" }))).status).toBe(422);
    const closed = internalApi(
      testDeps({
        sessions: {
          create: async () => ({ ok: false, reason: "sign_up_closed" }),
        },
      }),
    );
    const refused = await post(closed, "/auth/sign-up/atproto", JSON.stringify({ nonce: NONCE }));
    expect(refused.status).toBe(400);
    expect(((await problemOf(refused)) as { code: string }).code).toBe("sign_up_closed");
  });

  test("an error no handler caught is 500 failed, without its message", async () => {
    const app = internalApi(
      testDeps({
        sessions: {
          start: async () => {
            throw new Error("secret detail did:plc:abc");
          },
        },
      }),
    );
    const response = await post(
      app,
      "/auth/sign-in/atproto",
      JSON.stringify({ handle: "alice.example.com", nonce: NONCE }),
    );
    expect(response.status).toBe(500);
    expect(await problemOf(response)).toEqual({
      type: "about:blank",
      title: "Internal Server Error",
      status: 500,
      code: "failed",
    });
  });

  test("a route's own refusal, and the origin gate's", async () => {
    const app = internalApi(testDeps({ sessions: { current: async () => null } }));
    const none = await app.handle(new Request("http://backend/me/session"));
    expect(none.status).toBe(401);
    expect(await problemOf(none)).toEqual({
      type: "about:blank",
      title: "Unauthorized",
      status: 401,
      code: "no_session",
    });
    const foreign = await app.handle(
      new Request("http://backend/me/session", {
        headers: { cookie: "x=1", origin: "https://evil.example" },
      }),
    );
    expect(foreign.status).toBe(403);
    expect(((await problemOf(foreign)) as { code: string }).code).toBe("untrusted_origin");
    const ok = await app.handle(
      new Request("http://backend/me/session", {
        headers: { cookie: "x=1", origin: WEB_ORIGIN },
      }),
    );
    expect(ok.status).toBe(401);
  });

  test("a success is plain JSON", async () => {
    const app = internalApi(
      testDeps({
        sessions: {
          current: async () => ({
            did: parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did,
            expiresAt: new Date(),
          }),
          email: async () => ({ status: "unknown", asked: null }),
          legal: async () => null,
        },
      }),
    );
    const response = await app.handle(new Request("http://backend/me/session"));
    expect(response.headers.get("content-type")).toStartWith("application/json");
  });
});

describe("the caller's legal agreement", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  const AGREED = { terms: "2026-12-01", privacy: "2026-11-30" };
  const put = (app: ReturnType<typeof internalApi>, body: unknown) =>
    app.handle(
      new Request("http://backend/me/legal", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );

  test("the_versions_are_recorded_and_read_back_with_the_session", async () => {
    let kept: unknown = null;
    const app = internalApi(
      testDeps({
        sessions: {
          current: async () => ({ did: ME, expiresAt: new Date() }),
          email: async () => ({ status: "confirmed", asked: null }),
          acceptLegal: async (_headers, versions) => {
            kept = versions;
            return true;
          },
          legal: async () => kept as typeof AGREED | null,
        },
      }),
    );
    expect((await put(app, AGREED)).status).toBe(204);
    expect(kept).toEqual(AGREED);
    expect(
      ((await (await app.handle(new Request("http://backend/me/session"))).json()) as { legal: unknown }).legal,
    ).toEqual(AGREED);
  });

  test("a_version_that_is_not_a_date_or_a_missing_session_records_nothing", async () => {
    let calls = 0;
    const app = internalApi(
      testDeps({
        sessions: {
          current: async () => ({ did: ME, expiresAt: new Date() }),
          acceptLegal: async () => {
            calls++;
            return false;
          },
        },
      }),
    );
    expect((await put(app, { terms: "latest", privacy: "2026-11-30" })).status).toBeGreaterThanOrEqual(400);
    expect(calls).toBe(0);
    expect((await put(app, AGREED)).status).toBe(401);
  });
});

describe("the caller's email confirmation", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  const EXPIRES = new Date("2026-12-09T12:00:00.000Z");
  /** A signed-in caller whose email check answers `check`, recording whether each read was asked to be fresh. */
  function withEmail(check: EmailCheck | null) {
    const fresh: boolean[] = [];
    const asked: unknown[] = [];
    const app = internalApi(
      testDeps({
        sessions: {
          current: async () => ({ did: ME, expiresAt: EXPIRES }),
          email: async (_headers, isFresh) => {
            fresh.push(isFresh);
            return check;
          },
          legal: async () => (check === null ? undefined : null),
        },
        authorizer: {
          may: async (...args) => {
            asked.push(args);
            return "deny";
          },
        },
      }),
    );
    return { app, fresh, asked };
  }
  const read = (app: ReturnType<typeof internalApi>) => app.handle(new Request("http://backend/me/session"));
  const recheck = (app: ReturnType<typeof internalApi>) =>
    app.handle(new Request("http://backend/me/email/check", { method: "POST" }));

  test("the session read answers the cached or rechecked status, never forcing a PDS read", async () => {
    for (const status of ["confirmed", "unconfirmed", "unknown"] as const) {
      const { app, fresh, asked } = withEmail({ status, asked: null });
      const response = await read(app);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        did: ME,
        expiresAt: EXPIRES.toISOString(),
        email: status,
        legal: null,
      });
      expect(fresh).toEqual([false]);
      expect(asked).toEqual([]);
    }
  });

  test("a grant found revoked, or a session gone between the reads, is no session", async () => {
    for (const check of [{ status: "ended", asked: "ended" } as const, null]) {
      const response = await read(withEmail(check).app);
      expect(response.status).toBe(401);
      expect(((await problemOf(response)) as { code: string }).code).toBe("no_session");
    }
  });

  test("a check asks the PDS now and answers the status; the caller's own, so the authorizer is not asked", async () => {
    const { app, fresh, asked } = withEmail({
      status: "confirmed",
      asked: "confirmed",
    });
    const response = await recheck(app);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ email: "confirmed" });
    expect(fresh).toEqual([true]);
    expect(asked).toEqual([]);
    // A grant without account:email cannot say: unknown, which web lets through.
    expect(await (await recheck(withEmail({ status: "unknown", asked: "unknown_scope" }).app)).json()).toEqual({
      email: "unknown",
    });
  });

  test("a PDS that does not answer is 503 pds_unreachable, even with a cached answer", async () => {
    const response = await recheck(withEmail({ status: "unconfirmed", asked: "unavailable" }).app);
    expect(response.status).toBe(503);
    expect(((await problemOf(response)) as { code: string }).code).toBe("pds_unreachable");
  });

  test("a check without a session, or on a revoked grant, is 401", async () => {
    expect((await recheck(withEmail({ status: "ended", asked: "ended" }).app)).status).toBe(401);
    expect((await recheck(withEmail(null).app)).status).toBe(401);
    const anonymous = internalApi(testDeps({ sessions: { current: async () => null } }));
    expect((await recheck(anonymous)).status).toBe(401);
  });
});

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
    expect((await patch(app, { displayName: "x" })).status).toBe(401);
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
                handle: "alice.example.com",
                displayName: "Alice",
              },
            };
          },
          edit: async (did, { displayName }) => {
            asked.push(did);
            return {
              ok: true,
              profile: {
                did,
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
      handle: "alice.example.com",
      displayName: "Alice",
    });
    const written = await patch(app, { displayName: "Ada", did: OTHER });
    expect(await written.json()).toEqual({ did: ME, displayName: "Ada" });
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
      const response = await patch(app, { [field]: "x" });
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
    const response = await patch(app, {});
    expect(response.status).toBe(422);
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
      const response = await patch(app, { displayName: "x" });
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
      await patch(app, { displayName: "x" }),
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
      await patch(app, { displayName: "x" }),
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

describe("a community as anyone sees it", () => {
  const GROUP = parseDid("did:plc:cccccccccccccccccccccccc") as Did;
  const get = (app: ReturnType<typeof internalApi>, actor: string) =>
    app.handle(new Request(`http://backend/communities/${actor}`));

  test("anyone may ask, signed out too, and gets what the host shows a stranger", async () => {
    const asked: string[] = [];
    const app = internalApi(
      testDeps({
        communities: async (actor) => {
          asked.push(actor);
          return {
            ok: true,
            community: {
              did: GROUP,
              handle: "riders.c.unset.test",
              about: { displayName: "Riders" },
            },
          };
        },
      }),
    );
    const response = await get(app, "riders.c.unset.test");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      did: GROUP,
      handle: "riders.c.unset.test",
      about: { displayName: "Riders" },
    });
    expect(asked).toEqual(["riders.c.unset.test"]);
  });

  test("no such community, an unreachable host and no host at all each say so", async () => {
    for (const [communities, status, code] of [
      [async () => ({ ok: false, reason: "not_found" }) as const, 404, "not_found"],
      [async () => ({ ok: false, reason: "unavailable" }) as const, 503, "host_unreachable"],
      [undefined, 503, "communities_unavailable"],
    ] as const) {
      const response = await get(internalApi(testDeps({ communities })), "riders.c.unset.test");
      expect(response.status).toBe(status);
      expect(((await problemOf(response)) as { code: string }).code).toBe(code);
    }
  });
});

describe("communities anyone can find", () => {
  const list = (app: ReturnType<typeof internalApi>) => app.handle(new Request("http://backend/communities"));
  const group = (n: number) => parseDid(`did:plc:${"wxyz"[n - 1]?.repeat(24) ?? ""}`) as Did;
  const open = (did: Did, name: string) =>
    ({ ok: true, community: { did, handle: `${name}.c.unset.test`, about: { displayName: name } } }) as const;

  test("anyone may ask, and gets the newest communities whose about is public, nothing else", async () => {
    const app = internalApi(
      testDeps({
        listedCommunities: async () => [group(1), group(2), group(3), group(4)],
        communities: async (actor) => {
          if (actor === group(1)) return open(group(1), "riders");
          if (actor === group(2)) return { ok: true, community: { did: group(2), handle: "quiet.c.unset.test" } };
          if (actor === group(3)) return { ok: false, reason: "not_found" };
          return open(group(4), "bakers");
        },
      }),
    );
    const response = await list(app);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: [
        { did: group(1), handle: "riders.c.unset.test", displayName: "riders" },
        { did: group(4), handle: "bakers.c.unset.test", displayName: "bakers" },
      ],
    });
  });

  test("a host that answers none, a list that cannot be read and no host at all each say so", async () => {
    for (const [deps, status, code] of [
      [
        { listedCommunities: async () => [group(1)], communities: async () => ({ ok: false, reason: "unavailable" }) },
        503,
        "host_unreachable",
      ],
      [
        {
          listedCommunities: () => Promise.reject(new Error("down")),
          communities: async () => open(group(1), "riders"),
        },
        500,
        "failed",
      ],
      [{ listedCommunities: async () => [group(1)], communities: undefined }, 503, "communities_unavailable"],
    ] as const) {
      const response = await list(internalApi(testDeps(deps as never)));
      expect(response.status).toBe(status);
      expect(((await problemOf(response)) as { code: string }).code).toBe(code);
    }
  });

  test("no community yet is an empty list", async () => {
    const app = internalApi(
      testDeps({ listedCommunities: async () => [], communities: async () => open(group(1), "x") }),
    );
    expect(await (await list(app)).json()).toEqual({ data: [] });
  });
});

const unusedWrite = async (): Promise<never> => {
  throw new Error("the join form was written");
};

describe("a member and their communities", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  const GROUP = parseDid("did:plc:cccccccccccccccccccccccc") as Did;
  const OTHER = parseDid("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb") as Did;
  const signedIn = {
    current: async () => ({ did: ME, expiresAt: new Date() }),
  };
  const riders = async () =>
    ({
      ok: true,
      community: { did: GROUP, handle: "riders.c.unset.test" },
    }) as const;
  const call = (app: ReturnType<typeof internalApi>, method: string, path: string) =>
    app.handle(new Request(`http://backend${path}`, { method }));
  type Membership = NonNullable<Parameters<typeof testDeps>[0]>["membership"];
  const membership = (port: Partial<NonNullable<Membership>>): NonNullable<Membership> => ({
    ...(testDeps().membership as NonNullable<Membership>),
    ...port,
  });

  test("lists the caller's own communities, asked as them", async () => {
    const asked: Did[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        membership: membership({
          communitiesOf: async (member) => {
            asked.push(member);
            return {
              ok: true,
              value: [
                {
                  did: GROUP,
                  handle: "riders.c.unset.test",
                  displayName: "Riders",
                },
              ],
            };
          },
        }),
      }),
    );
    const response = await call(app, "GET", "/me/communities");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: [{ did: GROUP, handle: "riders.c.unset.test", displayName: "Riders" }],
    });
    expect(asked).toEqual([ME]);
  });

  test("a visitor is refused before the host is asked", async () => {
    const app = internalApi(
      testDeps({
        sessions: { current: async () => null },
        communities: riders,
      }),
    );
    for (const [method, path] of [
      ["GET", "/me/communities"],
      ["GET", "/me/communities/riders.c.unset.test"],
      ["PUT", "/me/communities/riders.c.unset.test"],
      ["DELETE", "/me/communities/riders.c.unset.test"],
      ["GET", "/communities/riders.c.unset.test/members"],
      ["PUT", `/communities/riders.c.unset.test/members/${ME}`],
      ["DELETE", `/communities/riders.c.unset.test/requests/${ME}`],
      ["GET", "/communities/riders.c.unset.test/tabs/members"],
      ["GET", "/communities/riders.c.unset.test/tabs/admins"],
      ["GET", "/communities/riders.c.unset.test/tabs/public/documents"],
      ["DELETE", "/communities/riders.c.unset.test/avatar"],
      ["GET", "/communities/riders.c.unset.test/tabs/public/pictures"],
    ] as const)
      expect((await call(app, method, path)).status).toBe(401);
    const settings = await app.handle(
      new Request("http://backend/communities/riders.c.unset.test", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ joinPolicy: "invite" }),
      }),
    );
    expect(settings.status).toBe(401);
  });

  test("joining an open community lets the caller in; one already joined is not asked again", async () => {
    const joins: [Did, Did][] = [];
    let status: "none" | "member" = "none";
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        communities: riders,
        membership: membership({
          standing: async () => ({
            ok: true,
            value: { status, joinPolicy: "open", admits: false, tabs: ["public"] },
          }),
          join: async (member, group) => {
            joins.push([member, group]);
            status = "member";
            return { ok: true, value: "member" };
          },
        }),
      }),
    );
    const first = await call(app, "PUT", "/me/communities/riders.c.unset.test");
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({
      did: GROUP,
      status: "member",
      joinPolicy: "open",
      admits: false,
      tabs: ["public"],
    });
    expect((await call(app, "PUT", "/me/communities/riders.c.unset.test")).status).toBe(200);
    expect(joins).toEqual([[ME, GROUP]]);
  });

  test("asking to join sends the answers to the join form's questions with the request", async () => {
    const joins: [Did, Did, string | undefined][] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        communities: riders,
        membership: membership({
          standing: async () => ({
            ok: true,
            value: { status: "none", joinPolicy: "approval", admits: false, tabs: ["public"] },
          }),
          join: async (member, group, message) => {
            joins.push([member, group, message]);
            return { ok: true, value: "pending" };
          },
        }),
        joinForms: {
          read: async () => ({
            ok: true,
            value: {
              rules: [],
              questions: ["Why join?", "Where do you ride?"],
            },
          }),
          write: unusedWrite,
        },
      }),
    );
    const ask = (body?: unknown) =>
      app.handle(
        new Request("http://backend/me/communities/riders.c.unset.test", {
          method: "PUT",
          ...(body === undefined
            ? {}
            : {
                headers: { "content-type": "application/json" },
                body: JSON.stringify(body),
              }),
        }),
      );
    expect((await ask({ answers: ["Fun", " Hills "] })).status).toBe(200);
    const missing = await ask();
    expect([missing.status, ((await missing.json()) as { code: string }).code]).toEqual([400, "answers_needed"]);
    expect((await ask({ answers: ["Fun", ""] })).status).toBe(400);
    expect((await ask({ answers: ["Fun", "h".repeat(251)] })).status).toBe(400);
    expect(joins).toEqual([[ME, GROUP, "Why join?\nFun\n\nWhere do you ride?\nHills"]]);
  });

  test("an open community takes no answers, and its join form is never read", async () => {
    const joins: (string | undefined)[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        communities: riders,
        membership: membership({
          standing: async () => ({
            ok: true,
            value: { status: "none", joinPolicy: "open", admits: false, tabs: ["public"] },
          }),
          join: async (_member, _group, message) => {
            joins.push(message);
            return { ok: true, value: "member" };
          },
        }),
      }),
    );
    expect((await call(app, "PUT", "/me/communities/riders.c.unset.test")).status).toBe(200);
    expect(joins).toEqual([undefined]);
  });

  test("anyone reads a community's join form; an admin saves it as the group, and others are forbidden", async () => {
    const written: unknown[] = [];
    let allowed = true;
    const joinForms = {
      read: async (group: Did) => {
        expect(group).toBe(GROUP);
        return {
          ok: true,
          value: { rules: [{ title: "Be kind" }], questions: ["Why join?"] },
        } as const;
      },
      write: async (member: Did, group: Did, record: Record<string, unknown>) => {
        written.push([member, group, record]);
        return allowed ? ({ ok: true, value: null } as const) : ({ ok: false, failure: "forbidden" } as const);
      },
    };
    const visitor = internalApi(
      testDeps({
        sessions: { current: async () => null },
        communities: riders,
        joinForms,
      }),
    );
    const read = await call(visitor, "GET", "/communities/riders.c.unset.test/join-form");
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({
      rules: [{ title: "Be kind" }],
      questions: ["Why join?"],
    });
    const app = internalApi(testDeps({ sessions: signedIn, communities: riders, joinForms }));
    const save = (target: ReturnType<typeof internalApi>, body: unknown) =>
      target.handle(
        new Request("http://backend/communities/riders.c.unset.test/join-form", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
    expect(
      (
        await save(app, {
          rules: [{ title: " Be kind " }],
          questions: ["Why join?"],
        })
      ).status,
    ).toBe(204);
    expect(written).toEqual([
      [
        ME,
        GROUP,
        {
          $type: "sh.unset.community.joinForm",
          rules: [{ title: "Be kind" }],
          questions: ["Why join?"],
        },
      ],
    ]);
    const long = await save(app, { rules: [], questions: ["q".repeat(121)] });
    expect([long.status, ((await long.json()) as { code: string }).code]).toEqual([400, "invalid_request"]);
    expect((await save(visitor, { rules: [], questions: [] })).status).toBe(401);
    allowed = false;
    expect((await save(app, { rules: [], questions: [] })).status).toBe(403);
    expect(written).toHaveLength(2);
  });

  test("refusals from the host keep their meaning", async () => {
    for (const [failure, status] of [
      ["join_closed", 409],
      ["scope_missing", 403],
      ["session_ended", 401],
      ["host_unreachable", 503],
    ] as const) {
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          communities: riders,
          membership: membership({
            standing: async () => ({
              ok: true,
              value: { status: "none", admits: false, tabs: ["public"] },
            }),
            join: async () => ({ ok: false, failure }),
          }),
        }),
      );
      const response = await call(app, "PUT", "/me/communities/riders.c.unset.test");
      expect(response.status).toBe(status);
      expect(((await problemOf(response)) as { code: string }).code).toBe(failure);
    }
  });

  test("leaving answers no content, and the last admin cannot leave", async () => {
    let lastAdmin = false;
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        communities: riders,
        membership: membership({
          leave: async () => (lastAdmin ? { ok: false, failure: "last_admin" } : { ok: true, value: null }),
        }),
      }),
    );
    expect((await call(app, "DELETE", "/me/communities/riders.c.unset.test")).status).toBe(204);
    lastAdmin = true;
    const refused = await call(app, "DELETE", "/me/communities/riders.c.unset.test");
    expect(refused.status).toBe(409);
    expect(((await problemOf(refused)) as { code: string }).code).toBe("last_admin");
  });

  test("the member list is the host's to give: someone it refuses gets forbidden", async () => {
    let allowed = true;
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        communities: riders,
        membership: membership({
          members: async () =>
            allowed
              ? {
                  ok: true,
                  value: [
                    {
                      did: ME,
                      handle: "me.unset.test",
                      roles: ["admin", "member"],
                    },
                  ],
                }
              : { ok: false, failure: "forbidden" },
        }),
      }),
    );
    const listed = await call(app, "GET", "/communities/riders.c.unset.test/members");
    expect(await listed.json()).toEqual({
      data: [{ did: ME, handle: "me.unset.test", roles: ["admin", "member"] }],
    });
    allowed = false;
    expect((await call(app, "GET", "/communities/riders.c.unset.test/members")).status).toBe(403);
  });

  test("an admin lets someone in or turns them down, as the host allows; others are forbidden", async () => {
    const answered: [Did, Did, Did, boolean][] = [];
    let allowed = true;
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        communities: riders,
        membership: membership({
          answer: async (member, group, requester, admit) => {
            answered.push([member, group, requester, admit]);
            return allowed ? { ok: true, value: null } : { ok: false, failure: "forbidden" };
          },
        }),
      }),
    );
    expect((await call(app, "PUT", `/communities/riders.c.unset.test/members/${OTHER}`)).status).toBe(204);
    expect((await call(app, "DELETE", `/communities/riders.c.unset.test/requests/${OTHER}`)).status).toBe(204);
    expect(answered).toEqual([
      [ME, GROUP, OTHER, true],
      [ME, GROUP, OTHER, false],
    ]);
    allowed = false;
    expect((await call(app, "PUT", `/communities/riders.c.unset.test/members/${OTHER}`)).status).toBe(403);
    expect((await call(app, "PUT", "/communities/riders.c.unset.test/members/not-a-did")).status).toBe(404);
    expect(answered).toHaveLength(3);
  });

  test("a request waiting reaches the admin's inbox once, and letting someone in reaches theirs", async () => {
    const ADMIN = parseDid("did:plc:dddddddddddddddddddddddd") as Did;
    const inbox: [Did, string, string | undefined][] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        communities: riders,
        membership: membership({
          standing: async () => ({
            ok: true,
            value: { status: "none", joinPolicy: "approval", admits: false, tabs: ["public"] },
          }),
          join: async () => ({ ok: true, value: "pending" }),
          answer: async () => ({ ok: true, value: null }),
        }),
        joinForms: { read: async () => ({ ok: true, value: { rules: [], questions: [] } }), write: unusedWrite },
        notices: createCommunityNotices({
          holders: async () => [ADMIN],
          admits: async (member) => member === ADMIN,
          tell: async (to, reason, _group, topic) => {
            inbox.push([to, reason, topic]);
          },
          forget: async () => undefined,
        }),
      }),
    );
    expect((await call(app, "PUT", "/me/communities/riders.c.unset.test")).status).toBe(200);
    await Bun.sleep(0);
    expect(inbox).toEqual([[ADMIN, "community_join_request", "riders.c.unset.test"]]);
    expect((await call(app, "PUT", `/communities/riders.c.unset.test/members/${OTHER}`)).status).toBe(204);
    await Bun.sleep(0);
    expect(inbox).toEqual([
      [ADMIN, "community_join_request", "riders.c.unset.test"],
      [OTHER, "community_accepted", "riders.c.unset.test"],
    ]);
  });

  test("leaving forgets the caller's notification choices for that community", async () => {
    const forgot: [Did, Did][] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        communities: riders,
        membership: membership({ leave: async () => ({ ok: true, value: null }) }),
        notices: createCommunityNotices({
          holders: async () => [],
          admits: async () => false,
          tell: async () => undefined,
          forget: async (member, group) => {
            forgot.push([member, group]);
          },
        }),
      }),
    );
    expect((await call(app, "DELETE", "/me/communities/riders.c.unset.test")).status).toBe(204);
    await Bun.sleep(0);
    expect(forgot).toEqual([[ME, GROUP]]);
  });

  test("activity lists joins to members, adds waiting requests for admins, and is forbidden to others", async () => {
    let admits = true;
    let member = true;
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        communities: riders,
        membership: membership({
          joined: async () =>
            member
              ? { ok: true, value: [{ did: ME, createdAt: "2026-12-01T00:00:00.000Z" }] }
              : { ok: false, failure: "forbidden" },
          members: async () => ({ ok: true, value: [{ did: ME, handle: "me.unset.test", roles: ["member"] }] }),
          standing: async () => ({
            ok: true,
            value: admits
              ? {
                  status: "member",
                  admits: true,
                  tabs: ["public", "members", "admins"],
                  requests: [{ did: OTHER, createdAt: "2026-12-02T00:00:00.000Z", message: "Hello" }],
                }
              : { status: "member", admits: false, tabs: ["public", "members"] },
          }),
        }),
      }),
    );
    const read = async () => call(app, "GET", "/communities/riders.c.unset.test/activity");
    expect(await (await read()).json()).toEqual({
      data: [
        { kind: "asked", did: OTHER, at: "2026-12-02T00:00:00.000Z", message: "Hello" },
        { kind: "joined", did: ME, handle: "me.unset.test", at: "2026-12-01T00:00:00.000Z" },
      ],
    });
    admits = false;
    expect(await (await read()).json()).toEqual({
      data: [{ kind: "joined", did: ME, handle: "me.unset.test", at: "2026-12-01T00:00:00.000Z" }],
    });
    member = false;
    expect((await read()).status).toBe(403);
  });

  test("activity says the host is unreachable rather than showing nothing", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        communities: riders,
        membership: membership({
          joined: async () => ({ ok: false, failure: "host_unreachable" }),
          members: async () => ({ ok: false, failure: "host_unreachable" }),
          standing: async () => ({ ok: false, failure: "host_unreachable" }),
        }),
      }),
    );
    expect((await call(app, "GET", "/communities/riders.c.unset.test/activity")).status).toBe(503);
  });

  test("activity orders joins and requests by when they happened, whatever form the host wrote the time in", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        communities: riders,
        membership: membership({
          joined: async () => ({ ok: true, value: [{ did: ME, createdAt: "2026-12-01T10:00:00.000Z" }] }),
          members: async () => ({ ok: true, value: [] }),
          standing: async () => ({
            ok: true,
            value: {
              status: "member",
              admits: true,
              tabs: ["public", "members", "admins"],
              requests: [
                { did: OTHER, createdAt: "2026-12-01T09:00:00Z" },
                { did: OTHER, createdAt: "not a time" },
              ],
            },
          }),
        }),
      }),
    );
    const body = (await (await call(app, "GET", "/communities/riders.c.unset.test/activity")).json()) as {
      data: unknown[];
    };
    expect(body.data).toEqual([
      { kind: "joined", did: ME, at: "2026-12-01T10:00:00.000Z" },
      { kind: "asked", did: OTHER, at: "2026-12-01T09:00:00.000Z" },
    ]);
  });

  test("an admin's picture draft becomes the community's avatar; an old draft or a forbidden admin is refused", async () => {
    const DRAFT_ID = "8f9c2b1e-3d4a-4b5c-9e6f-7a8b9c0d1e2f";
    const WEBP = new Uint8Array([1, 2, 3]);
    const set: [Did, Did, Uint8Array | null][] = [];
    let answer: { ok: true; value: null } | { ok: false; failure: "forbidden" } | { ok: false; code: "image_limit" } = {
      ok: true,
      value: null,
    };
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        communities: riders,
        images: {
          draft: async (did, id) => (did === ME && id === DRAFT_ID ? { webp: WEBP, width: 1, height: 1 } : undefined),
        },
        membership: membership({
          setAvatar: async (member, group, webp) => {
            set.push([member, group, webp]);
            return answer;
          },
        }),
      }),
    );
    const put = (draft: string) =>
      app.handle(
        new Request("http://backend/communities/riders.c.unset.test/avatar", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ draft }),
        }),
      );
    expect((await put(DRAFT_ID)).status).toBe(204);
    const gone = await put("0f9c2b1e-3d4a-4b5c-9e6f-7a8b9c0d1e2f");
    expect([gone.status, ((await gone.json()) as { code: string }).code]).toEqual([404, "image_draft_missing"]);
    answer = { ok: false, code: "image_limit" };
    expect((await put(DRAFT_ID)).status).toBe(429);
    answer = { ok: false, failure: "forbidden" };
    expect((await put(DRAFT_ID)).status).toBe(403);
    const removed = await app.handle(
      new Request("http://backend/communities/riders.c.unset.test/avatar", { method: "DELETE" }),
    );
    expect(removed.status).toBe(403);
    expect(set).toEqual([
      [ME, GROUP, WEBP],
      [ME, GROUP, WEBP],
      [ME, GROUP, WEBP],
      [ME, GROUP, null],
    ]);
  });

  test("an admin changes how people join, as the group; one the host lets write nothing there is forbidden", async () => {
    const changed: [Did, Did, string][] = [];
    let allowed = true;
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        communities: riders,
        membership: membership({
          setJoinPolicy: async (member, group, joinPolicy) => {
            changed.push([member, group, joinPolicy]);
            return allowed ? { ok: true, value: null } : { ok: false, failure: "forbidden" };
          },
        }),
      }),
    );
    const patch = (body: unknown) =>
      app.handle(
        new Request("http://backend/communities/riders.c.unset.test", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
    expect((await patch({ joinPolicy: "approval" })).status).toBe(204);
    expect((await patch({ joinPolicy: "anyone" })).status).toBe(422);
    expect((await patch({})).status).toBe(422);
    allowed = false;
    const refused = await patch({ joinPolicy: "invite" });
    expect([refused.status, ((await refused.json()) as { code: string }).code]).toEqual([403, "forbidden"]);
    expect(changed).toEqual([
      [ME, GROUP, "approval"],
      [ME, GROUP, "invite"],
    ]);
  });

  test("an unknown community and no group host each say so", async () => {
    const unknown = internalApi(
      testDeps({
        sessions: signedIn,
        communities: async () => ({ ok: false, reason: "not_found" }),
      }),
    );
    expect((await call(unknown, "GET", "/me/communities/nobody.c.unset.test")).status).toBe(404);
    const none = internalApi(
      testDeps({
        sessions: signedIn,
        communities: undefined,
        membership: undefined,
      }),
    );
    const response = await call(none, "GET", "/me/communities/riders.c.unset.test");
    expect(response.status).toBe(503);
    expect(((await problemOf(response)) as { code: string }).code).toBe("communities_unavailable");
  });

  test("the Public tab is open to anyone; the Members and Admins tabs are read as the caller", async () => {
    const read: unknown[] = [];
    const card = {
      sourceUri: "at://x",
      kind: "text",
      text: "Welcome.",
    } as const;
    const tabs = async (group: Did, tab: unknown) => {
      read.push([group, tab]);
      return { ok: true, value: [card] } as const;
    };
    const visitor = internalApi(
      testDeps({
        sessions: { current: async () => null },
        communities: riders,
        tabs,
      }),
    );
    const open = await call(visitor, "GET", "/communities/riders.c.unset.test/tabs/public");
    expect(open.status).toBe(200);
    expect(await open.json()).toEqual({
      cards: [{ kind: "text", text: "Welcome." }],
    });
    const member = internalApi(testDeps({ sessions: signedIn, communities: riders, tabs }));
    expect((await call(member, "GET", "/communities/riders.c.unset.test/tabs/members")).status).toBe(200);
    expect((await call(member, "GET", "/communities/riders.c.unset.test/tabs/admins")).status).toBe(200);
    expect((await call(member, "GET", "/communities/riders.c.unset.test/tabs/owners")).status).toBe(422);
    expect(read).toEqual([
      [GROUP, { tab: "public" }],
      [GROUP, { tab: "members", member: ME }],
      [GROUP, { tab: "admins", member: ME }],
    ]);
  });

  test("a caller the host does not let read a role tab is forbidden", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        communities: riders,
        tabs: async () => ({ ok: false, failure: "forbidden" }),
      }),
    );
    for (const tab of ["members", "admins"]) {
      const response = await call(app, "GET", `/communities/riders.c.unset.test/tabs/${tab}`);
      expect(response.status).toBe(403);
      expect(((await response.json()) as { code: string }).code).toBe("forbidden");
    }
  });

  test("a tab is edited as the group, and a member the host lets write nothing there is forbidden", async () => {
    const asked: unknown[] = [];
    const written: unknown[] = [];
    const repo: CardRepo = {
      latestCommit: async () => ({ ok: true, cid: "space" }),
      loadPage: async () => ({ ok: true, value: null }),
      loadCard: async () => ({ ok: false, failure: "not_found" }),
      listRecords: async () => ({ ok: true, records: [] }),
      allocateRkey: () => "3jzfcijpj2z2a",
      uploadPicture: async () => ({ ok: false, failure: "failed" }),
      recordCid: async () => "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi",
      applyWrites: async (_did, writes) => {
        written.push(writes);
        return {
          ok: true,
          records: [
            {
              rkey: "3jzfcijpj2z2a",
              cid: "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi",
            },
          ],
        };
      },
    };
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        communities: riders,
        tabStore: async (member, group, tab) => {
          asked.push([member, group, tab]);
          return tab === "public" ? { ok: true, value: repo } : { ok: false, failure: "forbidden" };
        },
      }),
    );
    const save = (tab: string) =>
      app.handle(
        new Request(`http://backend/communities/riders.c.unset.test/tabs/${tab}/documents`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            documents: [{ rkey: "", cid: "", text: "Welcome." }],
          }),
        }),
      );
    const saved = await save("public");
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as { saved: unknown[] }).saved).toHaveLength(1);
    expect(written).toHaveLength(1);
    expect((await save("members")).status).toBe(403);
    expect((await call(app, "GET", "/communities/riders.c.unset.test/tabs/members/documents")).status).toBe(403);
    expect(asked).toEqual([
      [ME, GROUP, "public"],
      [ME, GROUP, "members"],
      [ME, GROUP, "members"],
    ]);
  });

  test("a picture on a tab is the admin's own draft, uploaded as the group, and the host's limit is said", async () => {
    const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
    const BLOB_CID = "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
    const FILE = { $type: "blob", ref: { $link: BLOB_CID }, mimeType: "image/webp", size: 3 } as const;
    const draftsAsked: unknown[] = [];
    const written: { collection: string; record: unknown }[][] = [];
    let upload: CardRepo["uploadPicture"] = async () => ({ ok: true, file: FILE });
    const repo: CardRepo = {
      latestCommit: async () => ({ ok: true, cid: "space" }),
      loadPage: async () => ({ ok: true, value: null }),
      loadCard: async () => ({ ok: false, failure: "not_found" }),
      listRecords: async () => ({ ok: true, records: [] }),
      allocateRkey: () => "3jzfcijpj2z2b",
      uploadPicture: (...args) => upload(...args),
      recordCid: async () => CID,
      applyWrites: async (_did, writes) => {
        written.push(writes.map((write) => ({ collection: write.collection, record: write.record })));
        return { ok: true, records: writes.map((write) => ({ rkey: write.rkey, cid: CID })) };
      },
    };
    const base = testDeps();
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        communities: riders,
        tabStore: async () => ({ ok: true, value: repo }),
        images: {
          ...base.images,
          draft: async (did: Did, id: string) => {
            draftsAsked.push([did, id]);
            return id === "8f9c2b1e-3d4a-4b5c-9e6f-7a8b9c0d1e2f"
              ? { webp: new Uint8Array([82, 73, 70]), width: 640, height: 480 }
              : undefined;
          },
        },
      }),
    );
    const save = () =>
      app.handle(
        new Request("http://backend/communities/riders.c.unset.test/tabs/public/documents", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            documents: [
              {
                rkey: "",
                cid: "",
                content: { kind: "pictures", images: [{ draft: "8f9c2b1e-3d4a-4b5c-9e6f-7a8b9c0d1e2f", alt: "Ride" }] },
              },
            ],
          }),
        }),
      );
    const saved = await save();
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as { saved: unknown[] }).saved).toHaveLength(1);
    expect(draftsAsked).toEqual([[ME, "8f9c2b1e-3d4a-4b5c-9e6f-7a8b9c0d1e2f"]]);
    expect(written[0]?.map((write) => write.collection)).toContain("sh.unset.embed.image");
    upload = async () => ({ ok: false, code: "image_limit" });
    const limited = (await (await save()).json()) as { refused: unknown[] };
    expect(limited.refused).toEqual([{ rkey: "", index: 0, code: "image_limit", field: "images/0" }]);
  });

  test("a tab's pictures are listed for an admin the host lets write there, and refused to anyone else", async () => {
    const image = (width: number) => ({
      $type: "sh.unset.embed.image",
      image: {
        $type: "blob",
        ref: { $link: "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku" },
        mimeType: "image/webp",
        size: 10,
      },
      aspectRatio: { width, height: 3 },
      createdAt: "2026-12-10T12:00:00.000Z",
    });
    const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
    const listedOf: string[] = [];
    const repo = {
      listRecords: async (_did: Did, collection: string) => {
        listedOf.push(collection);
        return {
          ok: true,
          records: [
            { rkey: "3jzfcijpj2z2b", cid: CID, value: image(4) },
            { rkey: "3jzfcijpj2z2a", cid: CID, value: { $type: "sh.unset.embed.image" } },
          ],
        } as const;
      },
    } as unknown as CardRepo;
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        communities: riders,
        tabStore: async (_member, _group, tab) =>
          tab === "public" ? { ok: true, value: repo } : { ok: false, failure: "forbidden" },
      }),
    );
    const listed = await call(app, "GET", "/communities/riders.c.unset.test/tabs/public/pictures");
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({
      did: GROUP,
      data: [{ rkey: "3jzfcijpj2z2b", cid: CID, width: 4, height: 3 }],
    });
    expect(listedOf).toEqual(["sh.unset.embed.image"]);
    expect((await call(app, "GET", "/communities/riders.c.unset.test/tabs/members/pictures")).status).toBe(403);
  });
});

describe("founding a community", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  const GROUP = parseDid("did:plc:cccccccccccccccccccccccc") as Did;
  const signedIn = {
    current: async () => ({ did: ME, expiresAt: new Date() }),
  };
  const allowed = { may: async () => "allow" as const };
  type Found = NonNullable<NonNullable<Parameters<typeof testDeps>[0]>["found"]>;
  const founding = (found: (member: Did, community: Parameters<Found>[1]) => ReturnType<Found>): Found =>
    Object.assign(found, { handleDomain: async () => ".c.unset.test" });
  const post = (app: ReturnType<typeof internalApi>, body: unknown) =>
    app.handle(
      new Request("http://backend/communities", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );

  test("anyone may ask what follows a community's name in its handle", async () => {
    let domain: string | undefined = ".c.unset.test";
    const app = internalApi(
      testDeps({
        sessions: { current: async () => null },
        found: Object.assign(async () => ({ ok: false, failure: "failed" }) as const, {
          handleDomain: async () => domain,
        }),
      }),
    );
    const response = await app.handle(new Request("http://backend/communities/handle-domain"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ domain: ".c.unset.test" });
    domain = undefined;
    expect((await app.handle(new Request("http://backend/communities/handle-domain"))).status).toBe(503);
  });

  test("founds it for the caller and answers its DID and handle", async () => {
    const asked: unknown[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        found: founding(async (member, community) => {
          asked.push([member, community]);
          return { ok: true, did: GROUP, handle: "riders.c.unset.test" };
        }),
      }),
    );
    const response = await post(app, {
      name: "riders",
      displayName: " Riders ",
      description: "  ",
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      did: GROUP,
      handle: "riders.c.unset.test",
    });
    expect(asked).toEqual([[ME, { name: "riders", displayName: "Riders", joinPolicy: "open" }]]);
  });

  test("a new member cannot found one, an unknown standing is trust_unavailable, and neither reaches the host", async () => {
    const asked: unknown[] = [];
    const app = (answer: "limited" | "unavailable") =>
      internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: allowed,
          trust: {
            ...testDeps().trust,
            allow: async (_did, action) => (asked.push(action), answer),
          },
          found: founding(async () => expect.unreachable()),
        }),
      );
    const limited = await post(app("limited"), {
      name: "riders",
      displayName: "Riders",
    });
    expect([limited.status, ((await limited.json()) as { code: string }).code]).toEqual([403, "new_member_limit"]);
    const unknown = await post(app("unavailable"), {
      name: "riders",
      displayName: "Riders",
    });
    expect([unknown.status, ((await unknown.json()) as { code: string }).code]).toEqual([503, "trust_unavailable"]);
    expect(asked).toEqual(["found", "found"]);
  });

  test("the founder picks how people join; anything but the three ways never reaches the host", async () => {
    const asked: unknown[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        found: founding(async (_member, community) => {
          asked.push(community.joinPolicy);
          return { ok: true, did: GROUP, handle: "riders.c.unset.test" };
        }),
      }),
    );
    for (const joinPolicy of ["approval", "invite"])
      expect((await post(app, { name: "riders", displayName: "Riders", joinPolicy })).status).toBe(201);
    expect(
      (
        await post(app, {
          name: "riders",
          displayName: "Riders",
          joinPolicy: "closed",
        })
      ).status,
    ).toBe(422);
    expect(asked).toEqual(["approval", "invite"]);
  });

  test("a taken handle, a refused admission and an old grant each say so", async () => {
    for (const [failure, status, code] of [
      ["handle_taken", 409, "handle_taken"],
      ["not_allowed", 403, "not_allowed"],
      ["scope_missing", 403, "scope_missing"],
      ["host_unreachable", 503, "host_unreachable"],
      ["failed", 502, "failed"],
      ["incomplete", 502, "incomplete"],
    ] as const) {
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: allowed,
          found: founding(async () => ({ ok: false, failure })),
        }),
      );
      const response = await post(app, {
        name: "riders",
        displayName: "Riders",
      });
      expect(response.status).toBe(status);
      expect(((await problemOf(response)) as { code: string }).code).toBe(code);
    }
  });

  test("a reserved handle or name never reaches the host, unless an official account founds it", async () => {
    const founded = founding(async () => ({
      ok: true as const,
      did: GROUP,
      handle: "unset-help.c.unset.test",
    }));
    const app = internalApi(testDeps({ sessions: signedIn, authorizer: allowed, found: founded }));
    const taken = await post(app, {
      name: "unset-help",
      displayName: "Riders",
    });
    expect([taken.status, ((await problemOf(taken)) as { code: string }).code]).toEqual([409, "handle_taken"]);
    const named = await post(app, {
      name: "riders",
      displayName: "Unset Support",
    });
    expect([named.status, ((await problemOf(named)) as { code: string }).code]).toEqual([400, "name_reserved"]);
    const official = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        found: founded,
        official: (did) => did === ME,
      }),
    );
    expect(
      (
        await post(official, {
          name: "unset-help",
          displayName: "Unset Support",
        })
      ).status,
    ).toBe(201);
  });

  test("without a group host nothing is founded", async () => {
    const app = internalApi(testDeps({ sessions: signedIn, authorizer: allowed, found: undefined }));
    const response = await post(app, { name: "riders", displayName: "Riders" });
    expect(response.status).toBe(503);
    expect(((await problemOf(response)) as { code: string }).code).toBe("communities_unavailable");
  });

  test("a name or description longer than the host takes never reaches it, counted in characters a person sees", async () => {
    const app = internalApi(testDeps({ sessions: signedIn, authorizer: allowed }));
    expect((await post(app, { name: "riders", displayName: "r".repeat(65) })).status).toBe(400);
    expect(
      (
        await post(app, {
          name: "riders",
          displayName: "Riders",
          description: "d".repeat(301),
        })
      ).status,
    ).toBe(400);
    expect((await post(app, { name: "riders", displayName: "   " })).status).toBe(400);
    // 58 families of four are 58 characters a person sees, though 638 UTF-16 code units.
    const families = "👨‍👩‍👧‍👦".repeat(58);
    const accepted = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        found: founding(async () => ({
          ok: true,
          did: GROUP,
          handle: "riders.c.unset.test",
        })),
      }),
    );
    expect((await post(accepted, { name: "riders", displayName: families })).status).toBe(201);
  });

  test("a name that is no DNS label never reaches the host", async () => {
    const app = internalApi(testDeps({ sessions: signedIn, authorizer: allowed }));
    for (const name of ["", "Riders", "-riders", "rid.ers"]) {
      expect((await post(app, { name, displayName: "Riders" })).status).toBe(422);
    }
  });

  test("a denied or unanswered check founds nothing", async () => {
    for (const may of [async () => "deny" as const, async () => "unavailable" as const]) {
      const app = internalApi(testDeps({ sessions: signedIn, authorizer: { may } }));
      expect([403, 503]).toContain((await post(app, { name: "riders", displayName: "Riders" })).status);
    }
    const anonymous = internalApi(testDeps({ sessions: { current: async () => null } }));
    expect((await post(anonymous, { name: "riders", displayName: "Riders" })).status).toBe(401);
  });
});

describe("who sees the caller's profile", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  const signedIn = {
    current: async () => ({ did: ME, expiresAt: new Date() }),
  };
  const allowed = { may: async () => "allow" as const };
  const patch = (app: ReturnType<typeof internalApi>, body: unknown) =>
    app.handle(
      new Request("http://backend/me/page", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );

  test("the level is the session's own, read and set", async () => {
    const asked: [string, Did, string?][] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        // No cards to move to match the new level (card-visibility.ts rehomeCards).
        cards: { loadPage: async () => ({ ok: true, value: null }) },
        pages: {
          get: async (did) => {
            asked.push(["get", did]);
            return { ok: true, visibility: "signed-in" };
          },
          set: async (did, visibility) => {
            asked.push(["set", did, visibility]);
            return { ok: true, visibility };
          },
        },
      }),
    );
    const read = await app.handle(new Request("http://backend/me/page"));
    expect(await read.json()).toEqual({ visibility: "signed-in" });
    const set = await patch(app, { visibility: "owner-only" });
    expect(set.status).toBe(200);
    expect(await set.json()).toEqual({ visibility: "owner-only" });
    expect(asked).toEqual([
      ["get", ME],
      ["set", ME, "owner-only"],
    ]);
  });

  test("a level that left a card where it was answers how many and queues the page for the graph worker", async () => {
    const queued: Did[] = [];
    const settled = (unread: boolean) =>
      internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: allowed,
          // An unreadable page moves nothing and counts one card left (card-visibility.ts rehomeCards).
          cards: {
            loadPage: async () => (unread ? { ok: false, failure: "pds_unreachable" } : { ok: true, value: null }),
          },
          pages: { set: async (_did, visibility) => ({ ok: true, visibility }) },
          pageChanges: { enqueue: async (did) => void queued.push(did) },
        }),
      );
    const left = await patch(settled(true), { visibility: "owner-only" });
    expect(await left.json()).toEqual({ visibility: "owner-only", unmoved: 1 });
    expect(queued).toEqual([ME]);
    const moved = await patch(settled(false), { visibility: "owner-only" });
    expect(await moved.json()).toEqual({ visibility: "owner-only" });
    expect(queued).toEqual([ME]);
  });

  test("a level the lexicon does not know, or none, never reaches the operation", async () => {
    const app = internalApi(testDeps({ sessions: signedIn, authorizer: allowed }));
    for (const body of [{}, { visibility: "acquaintances" }, { visibility: null }]) {
      const response = await patch(app, body);
      expect(response.status).toBe(422);
      expect(((await problemOf(response)) as { code: string }).code).toBe("invalid_request");
    }
  });

  test("both ask the authorizer about the caller's own profile, and a denial reaches nothing", async () => {
    const asked: unknown[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: {
          may: async (_principal, action, resource) => {
            asked.push({ action, resource });
            return "deny";
          },
        },
      }),
    );
    expect((await app.handle(new Request("http://backend/me/page"))).status).toBe(403);
    expect((await patch(app, { visibility: "public" })).status).toBe(403);
    const own = { kind: "profile", id: ME };
    expect(asked).toEqual([
      { action: "read", resource: own },
      { action: "update", resource: own },
    ]);
  });

  test("no decision from the authorizer is a 503, and neither read nor write runs", async () => {
    // The `authorization_unavailable` case below is pages.set failing. This one is the check itself.
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: { may: async () => "unavailable" },
      }),
    );
    for (const response of [
      await app.handle(new Request("http://backend/me/page")),
      await patch(app, { visibility: "public" }),
    ]) {
      expect(response.status).toBe(503);
      expect(((await problemOf(response)) as { code: string }).code).toBe("authorization_unavailable");
    }
  });

  test("each write failure has its status", async () => {
    const cases = [
      ["session_ended", 401],
      ["scope_missing", 403],
      ["conflict", 409],
      ["failed", 502],
      ["pds_unreachable", 503],
      ["authorization_unavailable", 503],
    ] as const;
    for (const [reason, status] of cases) {
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: allowed,
          pages: { set: async () => ({ ok: false, reason }) },
        }),
      );
      const response = await patch(app, { visibility: "public" });
      expect(response.status).toBe(status);
      expect(((await problemOf(response)) as { code: string }).code).toBe(reason);
    }
  });
});

describe("saving the caller's cards", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  const signedIn = {
    current: async () => ({ did: ME, expiresAt: new Date() }),
  };
  const allowed = { may: async () => "allow" as const };
  const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
  const save = (app: ReturnType<typeof internalApi>, documents: unknown) =>
    app.handle(
      new Request("http://backend/me/page/documents", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ documents }),
      }),
    );

  test("a known card without its CID, a new card with one, or one card twice never reaches the PDS", async () => {
    // testDeps' cards fail the test if called, so reaching one fails here.
    const app = internalApi(testDeps({ sessions: signedIn, authorizer: allowed }));
    for (const documents of [
      [{ rkey: "3jzfcijpj2z2a", cid: "", text: "Later" }],
      [{ rkey: "", cid: CID, text: "A new shore" }],
      [
        { rkey: "3jzfcijpj2z2a", cid: CID, text: "Later" },
        { rkey: "3jzfcijpj2z2a", cid: CID, text: "Again" },
      ],
      // A card both edited and deleted, or deleted twice.
      [
        { rkey: "3jzfcijpj2z2a", cid: CID, text: "Later" },
        { rkey: "3jzfcijpj2z2a", cid: CID, delete: true },
      ],
      [
        { rkey: "3jzfcijpj2z2a", cid: CID, delete: true },
        { rkey: "3jzfcijpj2z2a", cid: CID, delete: true },
      ],
      // A card both edited and placed.
      [
        { rkey: "3jzfcijpj2z2a", cid: CID, text: "Later" },
        { rkey: "3jzfcijpj2z2a", cid: CID, place: true },
      ],
    ]) {
      const response = await save(app, documents);
      expect(response.status).toBe(400);
      expect(((await problemOf(response)) as { code: string }).code).toBe("invalid_request");
    }
  });

  test("a delete without its card or CID, a layout below the lexicon's minimums or an unknown surface is 422", async () => {
    // testDeps' cards fail the test if called, so reaching one fails here.
    const app = internalApi(testDeps({ sessions: signedIn, authorizer: allowed }));
    for (const documents of [
      // A delete names a card and its CID.
      [{ rkey: "", cid: "", delete: true }],
      [{ rkey: "3jzfcijpj2z2a", cid: "", delete: true }],
      // Layouts below the lexicon's minimums, or not whole numbers.
      [
        {
          rkey: "3jzfcijpj2z2a",
          cid: CID,
          text: "Later",
          layout: { x: -1, y: 0, w: 1, h: 1 },
        },
      ],
      [
        {
          rkey: "3jzfcijpj2z2a",
          cid: CID,
          text: "Later",
          layout: { x: 0, y: 0, w: 0, h: 1 },
        },
      ],
      [
        {
          rkey: "3jzfcijpj2z2a",
          cid: CID,
          text: "Later",
          layout: { x: 0, y: 0, w: 1, h: 0 },
        },
      ],
      [
        {
          rkey: "3jzfcijpj2z2a",
          cid: CID,
          text: "Later",
          layout: { x: 0.5, y: 0, w: 1, h: 1 },
        },
      ],
      [
        {
          rkey: "3jzfcijpj2z2a",
          cid: CID,
          text: "Later",
          layout: { x: 0, y: 0, w: 1 },
        },
      ],
      [{ rkey: "3jzfcijpj2z2a", cid: CID, text: "Later", surface: "glass" }],
      // An edit the edit shape refuses is never taken as a place-only entry with its text dropped.
      [{ rkey: "3jzfcijpj2z2a", cid: CID, text: "" }],
      [{ rkey: "3jzfcijpj2z2a", cid: CID, text: "x".repeat(80_001) }],
      [{ rkey: "3jzfcijpj2z2a", cid: CID, surface: "plain" }],
      // A place-only entry names a stored card and its CID, and a layout at the lexicon's minimums.
      [{ rkey: "", cid: "", place: true }],
      [{ rkey: "3jzfcijpj2z2a", cid: "", place: true }],
      [
        {
          rkey: "3jzfcijpj2z2a",
          cid: CID,
          place: true,
          layout: { x: 0, y: 0, w: 0, h: 1 },
        },
      ],
      // Without its marker an entry with no text is neither an edit nor a place.
      [{ rkey: "3jzfcijpj2z2a", cid: CID, layout: { x: 0, y: 0, w: 1, h: 1 } }],
      // A restyle names a stored card, its CID and a surface this version knows.
      [{ rkey: "3jzfcijpj2z2a", cid: CID, restyle: true }],
      [{ rkey: "3jzfcijpj2z2a", cid: CID, restyle: true, surface: "glass" }],
      [{ rkey: "3jzfcijpj2z2a", cid: "", restyle: true, surface: "plain" }],
    ]) {
      const response = await save(app, documents);
      expect(response.status, JSON.stringify(documents).slice(0, 120)).toBe(422);
      expect(((await problemOf(response)) as { code: string }).code).toBe("invalid_request");
    }
  });

  test("an edit that also says delete is an edit: Elysia drops the field the edit schema does not name", async () => {
    // Pins the actual behaviour (unknown fields are removed, not refused), so a card is never deleted by accident.
    const NOTE = `at://${ME}/sh.unset.card/3jzfcijpj2z2a`;
    const ops: string[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        cards: {
          latestCommit: async () => ({ ok: true, cid: CID }),
          loadPage: async () => ({
            ok: true,
            value: { $type: "sh.unset.actor.page", cards: [{ uri: NOTE }] },
          }),
          loadCard: async () => ({
            ok: true,
            cid: CID,
            value: {
              $type: "sh.unset.card",
              content: { $type: "sh.unset.md.defs#document", text: "Shore" },
            },
          }),
          applyWrites: async (_did, writes) => {
            ops.push(...writes.map((write) => `${write.op} ${write.rkey}`));
            return { ok: true, records: [{ rkey: "3jzfcijpj2z2a", cid: CID }] };
          },
        },
      }),
    );
    const response = await save(app, [{ rkey: "3jzfcijpj2z2a", cid: CID, text: "Later", delete: true }]);
    expect(response.status).toBe(200);
    expect(ops).toEqual(["update 3jzfcijpj2z2a"]);
    expect(((await response.json()) as { deleted: unknown }).deleted).toEqual([]);
  });

  test("a delete, a layout, a removed layout and a surface are accepted", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        cards: {
          latestCommit: async () => ({ ok: false, failure: "pds_unreachable" }),
        },
      }),
    );
    const response = await save(app, [
      { rkey: "3jzfcijpj2z2a", cid: CID, delete: true },
      {
        rkey: "3jzfcijpj2z2b",
        cid: CID,
        text: "Later",
        layout: { x: 0, y: 0, w: 5, h: 1 },
        surface: "plain",
      },
      { rkey: "3jzfcijpj2z2d", cid: CID, text: "After", layout: null },
      {
        rkey: "3jzfcijpj2z2e",
        cid: CID,
        place: true,
        layout: { x: 1, y: 2, w: 3, h: 1 },
      },
      { rkey: "3jzfcijpj2z2f", cid: CID, place: true },
      {
        rkey: "3jzfcijpj2z2g",
        cid: CID,
        restyle: true,
        surface: "outlined",
        layout: null,
      },
    ]);
    expect(response.status).toBe(200);
    expect(((await response.json()) as { unsaved: unknown }).unsaved).toEqual([
      { rkey: "3jzfcijpj2z2a", index: 0 },
      { rkey: "3jzfcijpj2z2b", index: 1 },
      { rkey: "3jzfcijpj2z2d", index: 2 },
      { rkey: "3jzfcijpj2z2e", index: 3 },
      { rkey: "3jzfcijpj2z2f", index: 4 },
      { rkey: "3jzfcijpj2z2g", index: 5 },
    ]);
  });

  test("the owner reads an empty card with its empty body and an unknown kind without one", async () => {
    const EMPTY = `at://${ME}/sh.unset.card/3jzfcijpj2z2e`;
    const UNKNOWN = `at://${ME}/sh.unset.card/3jzfcijpj2z2u`;
    const values: Record<string, unknown> = {
      "3jzfcijpj2z2e": {
        $type: "sh.unset.card",
        content: { $type: "sh.unset.card.skills", items: [] },
      },
      "3jzfcijpj2z2u": {
        $type: "sh.unset.card",
        surface: "plain",
        content: { $type: "com.example.card" },
      },
    };
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        cards: {
          loadPage: async () => ({
            ok: true,
            value: {
              $type: "sh.unset.actor.page",
              cards: [{ uri: EMPTY }, { uri: UNKNOWN, layout: { x: 0, y: 0, w: 1, h: 1 } }],
            },
          }),
          loadCard: async (_did, rkey) => ({
            ok: true,
            cid: CID,
            value: values[rkey],
          }),
        },
      }),
    );
    const read = await app.handle(new Request("http://backend/me/page/documents"));
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({
      cards: [
        { kind: "skills", rkey: "3jzfcijpj2z2e", cid: CID, items: [] },
        {
          kind: "unknown",
          rkey: "3jzfcijpj2z2u",
          cid: CID,
          surface: "plain",
          layout: { x: 0, y: 0, w: 1, h: 1 },
        },
      ],
    });
  });

  test("the owner reads their private cards after the public ones, each with its level", async () => {
    const PUBLIC = `at://${ME}/sh.unset.card/3jzfcijpj2z2p`;
    const MINE = `at://${ME}/sh.unset.card/3jzfcijpj2z2m`;
    const card = (text: string) => ({
      $type: "sh.unset.card",
      content: { $type: "sh.unset.md.defs#document", text },
    });
    const page = (uri: string, visibility?: string) => ({
      ok: true as const,
      value: {
        $type: "sh.unset.actor.page",
        cards: [{ uri, ...(visibility === undefined ? {} : { visibility }) }],
      },
    });
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        cards: {
          loadPage: async () => page(PUBLIC),
          loadCard: async () => ({ ok: true, cid: CID, value: card("Hi") }),
        },
        privateCards: {
          loadPage: async () => page(MINE, "owner-only"),
          loadCard: async () => ({
            ok: true,
            cid: CID,
            value: card("Only me"),
          }),
        },
      }),
    );
    const read = await app.handle(new Request("http://backend/me/page/documents"));
    expect(((await read.json()) as { cards: unknown[] }).cards).toEqual([
      { kind: "text", rkey: "3jzfcijpj2z2p", cid: CID, text: "Hi" },
      {
        kind: "text",
        rkey: "3jzfcijpj2z2m",
        cid: CID,
        text: "Only me",
        visibility: "owner-only",
      },
    ]);
  });

  test("marking a card for signed-in members records the page's level with the authorizer", async () => {
    const RKEY = "3jzfcijpj2z2m";
    const synced: string[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        pages: { sync: async (did) => (synced.push(did), true) },
        cards: { loadPage: async () => ({ ok: true, value: null }) },
        privateCards: {
          loadPage: async () => ({
            ok: true,
            value: {
              $type: "sh.unset.actor.page",
              cards: [
                {
                  uri: `at://${ME}/sh.unset.card/${RKEY}`,
                  visibility: "owner-only",
                },
              ],
              createdAt: "2026-12-02T00:00:00.000Z",
            },
          }),
          latestCommit: async () => ({ ok: true, cid: "rev1" }),
          loadCard: async () => ({ ok: true, cid: CID, value: {} }),
          applyWrites: async () => ({
            ok: true,
            records: [{ rkey: "self", cid: CID }],
          }),
        },
      }),
    );
    const response = await app.handle(
      new Request(`http://backend/me/page/cards/${RKEY}/visibility`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cid: CID, visibility: "signed-in" }),
      }),
    );
    expect(await response.json()).toEqual({
      cid: CID,
      visibility: "signed-in",
    });
    expect(synced).toEqual([ME]);
  });

  test("the owner reads a links card with its rkey and CID, and a restyle writes only its surface", async () => {
    const LINKS = `at://${ME}/sh.unset.card/3jzfcijpj2z2l`;
    const links = {
      $type: "sh.unset.card",
      content: {
        $type: "sh.unset.card.links",
        items: [{ uri: "https://example.com" }],
      },
      createdAt: "2026-11-25T15:00:00.000Z",
    };
    const written: unknown[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        cards: {
          latestCommit: async () => ({ ok: true, cid: CID }),
          loadPage: async () => ({
            ok: true,
            value: {
              $type: "sh.unset.actor.page",
              cards: [{ uri: LINKS, layout: { x: 0, y: 0, w: 1, h: 2 } }],
            },
          }),
          loadCard: async () => ({ ok: true, cid: CID, value: links }),
          applyWrites: async (_did, writes) => {
            written.push(...writes.map((write) => write.record));
            return {
              ok: true,
              records: [{ rkey: "3jzfcijpj2z2l", cid: "bafyrei-next" }],
            };
          },
        },
      }),
    );
    const read = await app.handle(new Request("http://backend/me/page/documents"));
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({
      cards: [
        {
          kind: "links",
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          layout: { x: 0, y: 0, w: 1, h: 2 },
          items: [{ uri: "https://example.com" }],
        },
      ],
    });
    // An entry that names both markers is a restyle, so its surface is never dropped.
    const response = await save(app, [
      {
        rkey: "3jzfcijpj2z2l",
        cid: CID,
        restyle: true,
        place: true,
        surface: "plain",
      },
    ]);
    expect(response.status).toBe(200);
    expect(((await response.json()) as { saved: unknown }).saved).toEqual([
      { rkey: "3jzfcijpj2z2l", cid: "bafyrei-next", index: 0 },
    ]);
    expect(written).toEqual([{ ...links, surface: "plain" }]);
  });

  test("a content write names a kind this version writes, with known values only", async () => {
    // testDeps' cards fail the test if called, so reaching one fails here.
    const app = internalApi(testDeps({ sessions: signedIn, authorizer: allowed }));
    const site = { uri: "https://example.com" };
    for (const documents of [
      // A markdown card keeps its text edit, and a kind this version does not know is not written.
      [
        {
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          content: { kind: "text", text: "Shore" },
        },
      ],
      [{ rkey: "3jzfcijpj2z2l", cid: CID, content: { kind: "unknown" } }],
      // Values the lexicon leaves open, which the editor only offers known ones of.
      [
        {
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          content: { kind: "links", show: "grid", items: [site] },
        },
      ],
      [
        {
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          content: { kind: "links", items: [{ ...site, icon: "myspace" }] },
        },
      ],
      [
        {
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          content: {
            kind: "contact",
            buttons: [{ type: "link", uri: site.uri, preset: "donate" }],
          },
        },
      ],
      [
        {
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          content: {
            kind: "contact",
            buttons: [{ type: "phone", number: "1" }],
          },
        },
      ],
      // The lexicon's list lengths and code-unit bounds, and a link with no address.
      [
        {
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          content: {
            kind: "links",
            items: Array.from({ length: 21 }, () => site),
          },
        },
      ],
      [
        {
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          content: { kind: "links", title: "x".repeat(1001), items: [] },
        },
      ],
      [
        {
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          content: { kind: "links", items: [{ uri: "" }] },
        },
      ],
      [
        {
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          content: {
            kind: "contact",
            buttons: Array.from({ length: 6 }, () => ({
              type: "email",
              address: "a@b.c",
            })),
          },
        },
      ],
      // The other kinds' shapes: a skill too long, a project without a title, an article without its address, an
      // unknown pictures show, a crop outside the lexicon's ranges, and code text over its bound.
      [
        {
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          content: { kind: "skills", items: ["x".repeat(401)] },
        },
      ],
      [
        {
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          content: { kind: "projects", items: [{ tag: "New" }] },
        },
      ],
      [
        {
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          content: { kind: "article", title: "Shore" },
        },
      ],
      [
        {
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          content: { kind: "pictures", show: "grid", images: [] },
        },
      ],
      [
        {
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          content: {
            kind: "pictures",
            images: [
              {
                image: {
                  uri: "at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/sh.unset.embed.image/3jzfcijpj2z2i",
                  cid: CID,
                },
                alt: "",
                crop: { aspect: "1:1", x: 10_000, y: 0, width: 1, height: 1 },
              },
            ],
          },
        },
      ],
      [
        {
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          content: { kind: "code", text: "x".repeat(40_001) },
        },
      ],
    ]) {
      const response = await save(app, documents);
      expect(response.status, JSON.stringify(documents).slice(0, 120)).toBe(422);
      expect(((await problemOf(response)) as { code: string }).code).toBe("invalid_request");
    }
  });

  test("a content write that also says place or restyle is a content write with its surface, and a refusal names its field", async () => {
    const LINKS = `at://${ME}/sh.unset.card/3jzfcijpj2z2l`;
    const links = {
      $type: "sh.unset.card",
      surface: "plain",
      content: {
        $type: "sh.unset.card.links",
        items: [{ uri: "https://example.com" }],
      },
      createdAt: "2026-11-25T15:00:00.000Z",
    };
    const written: unknown[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        cards: {
          latestCommit: async () => ({ ok: true, cid: CID }),
          loadPage: async () => ({
            ok: true,
            value: { $type: "sh.unset.actor.page", cards: [{ uri: LINKS }] },
          }),
          loadCard: async () => ({ ok: true, cid: CID, value: links }),
          applyWrites: async (_did, writes) => {
            written.push(...writes.map((write) => write.record));
            return {
              ok: true,
              records: [{ rkey: "3jzfcijpj2z2l", cid: "bafyrei-next" }],
            };
          },
        },
      }),
    );
    const content = {
      kind: "links",
      title: "Elsewhere",
      items: [{ uri: "https://example.org", icon: "github" }],
    };
    const response = await save(app, [
      {
        rkey: "3jzfcijpj2z2l",
        cid: CID,
        content,
        place: true,
        restyle: true,
        surface: "outlined",
      },
    ]);
    expect(response.status).toBe(200);
    expect(((await response.json()) as { saved: unknown }).saved).toEqual([
      { rkey: "3jzfcijpj2z2l", cid: "bafyrei-next", index: 0 },
    ]);
    expect(written).toEqual([
      {
        ...links,
        surface: "outlined",
        content: {
          $type: "sh.unset.card.links",
          title: "Elsewhere",
          items: [{ uri: "https://example.org", icon: "github" }],
        },
      },
    ]);
    const refused = await save(app, [
      {
        rkey: "3jzfcijpj2z2l",
        cid: CID,
        content: { kind: "links", items: [{ uri: "ftp://example.org" }] },
      },
    ]);
    expect(refused.status).toBe(200);
    expect(((await refused.json()) as { refused: unknown }).refused).toEqual([
      {
        rkey: "3jzfcijpj2z2l",
        code: "uri_scheme",
        index: 0,
        field: "items/0/uri",
      },
    ]);
  });

  test("content with an empty rkey and CID creates a card, and an rkey without a CID or the reverse is a malformed save", async () => {
    const written: unknown[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        cards: {
          latestCommit: async () => ({ ok: true, cid: CID }),
          loadPage: async () => ({
            ok: true,
            value: { $type: "sh.unset.actor.page", cards: [] },
          }),
          allocateRkey: () => "3jzfcijpj2z2n",
          applyWrites: async (_did, writes) => {
            written.push(...writes.map((write) => write.record));
            return {
              ok: true,
              records: [{ rkey: "3jzfcijpj2z2n", cid: "bafyrei-next" }],
            };
          },
        },
      }),
    );
    const response = await save(app, [
      {
        rkey: "",
        cid: "",
        content: { kind: "skills", items: ["Svelte"] },
        surface: "outlined",
      },
    ]);
    expect(response.status).toBe(200);
    expect(((await response.json()) as { saved: unknown }).saved).toEqual([
      { rkey: "3jzfcijpj2z2n", cid: "bafyrei-next", index: 0 },
    ]);
    expect(written[0]).toMatchObject({
      $type: "sh.unset.card",
      surface: "outlined",
      content: { $type: "sh.unset.card.skills", items: ["Svelte"] },
    });
    for (const [rkey, cid] of [
      ["", CID],
      ["3jzfcijpj2z2l", ""],
    ]) {
      const malformed = await save(app, [{ rkey, cid, content: { kind: "skills", items: [] } }]);
      expect(malformed.status).toBe(400);
    }
  });

  test("a pictures content write reorders the card's images, and a new image is refused by its place", async () => {
    const PICTURES = `at://${ME}/sh.unset.card/3jzfcijpj2z2p`;
    const use = (rkey: string) => ({
      image: { uri: `at://${ME}/sh.unset.embed.image/${rkey}`, cid: CID },
      alt: `Picture ${rkey}`,
    });
    const pictures = {
      $type: "sh.unset.card",
      content: {
        $type: "sh.unset.card.pictures",
        images: [use("3jzfcijpj2z2i"), use("3jzfcijpj2z2j")],
      },
      createdAt: "2026-11-25T15:00:00.000Z",
    };
    const written: unknown[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        cards: {
          latestCommit: async () => ({ ok: true, cid: CID }),
          loadPage: async () => ({
            ok: true,
            value: { $type: "sh.unset.actor.page", cards: [{ uri: PICTURES }] },
          }),
          loadCard: async () => ({ ok: true, cid: CID, value: pictures }),
          applyWrites: async (_did, writes) => {
            written.push(...writes.map((write) => write.record));
            return {
              ok: true,
              records: [{ rkey: "3jzfcijpj2z2p", cid: "bafyrei-next" }],
            };
          },
        },
      }),
    );
    const reordered = [use("3jzfcijpj2z2j"), { ...use("3jzfcijpj2z2i"), alt: "A shoreline" }];
    const response = await save(app, [
      {
        rkey: "3jzfcijpj2z2p",
        cid: CID,
        content: { kind: "pictures", show: "mosaic", images: reordered },
      },
    ]);
    expect(response.status).toBe(200);
    expect(written).toEqual([
      {
        ...pictures,
        content: {
          $type: "sh.unset.card.pictures",
          show: "mosaic",
          images: reordered,
        },
      },
    ]);
    const refused = await save(app, [
      {
        rkey: "3jzfcijpj2z2p",
        cid: CID,
        content: {
          kind: "pictures",
          images: [use("3jzfcijpj2z2i"), use("3jzfcijpj2z2z")],
        },
      },
    ]);
    expect(((await refused.json()) as { refused: unknown }).refused).toEqual([
      { rkey: "3jzfcijpj2z2p", code: "image_new", index: 0, field: "images/1" },
    ]);
  });

  test("several new cards, each with an empty rkey and CID, are accepted", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        cards: {
          // A new card's store is read from the page's level first (own-documents.ts saveOwnedPages).
          loadPage: async () => ({ ok: false, failure: "pds_unreachable" }),
          latestCommit: async () => ({ ok: false, failure: "pds_unreachable" }),
        },
      }),
    );
    const response = await save(app, [
      { rkey: "", cid: "", text: "One" },
      { rkey: "", cid: "", text: "Two" },
    ]);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      saved: [],
      deleted: [],
      conflicts: [],
      refused: [],
      unsaved: [
        { rkey: "", index: 0 },
        { rkey: "", index: 1 },
      ],
      stopped: "pds_unreachable",
    });
  });
});

describe("the caller's passkeys", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  const signedIn = {
    current: async () => ({ did: ME, expiresAt: new Date() }),
  };
  const routes = [
    ["GET", "/me/passkeys", undefined],
    ["POST", "/me/passkey-registrations", undefined],
    ["POST", "/me/passkeys", { ceremony: "c", response: {} }],
    ["PATCH", "/me/passkeys/x", { name: "Key" }],
    ["DELETE", "/me/passkeys/x", undefined],
    ["POST", "/me/passkey-assertions/options", undefined],
    ["POST", "/me/passkey-assertions", { ceremony: "c", response: {} }],
  ] as const;
  const send = (app: ReturnType<typeof internalApi>, [method, path, body]: (typeof routes)[number]) =>
    app.handle(
      new Request(`http://backend${path}`, {
        method,
        ...(body === undefined
          ? {}
          : {
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            }),
      }),
    );

  test("every route asks to manage the caller's own account's security, and a refusal reaches no passkey", async () => {
    for (const [decision, status, code] of [
      ["deny", 403, "forbidden"],
      ["unavailable", 503, "authorization_unavailable"],
    ] as const) {
      const asked: unknown[] = [];
      // testDeps' passkeys fail the test if called, so reaching one fails here.
      const app = internalApi(
        testDeps({
          sessions: signedIn,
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
    const app = internalApi(testDeps({ sessions: { current: async () => null } }));
    for (const route of routes) expect((await send(app, route)).status).toBe(401);
  });

  test("a WebAuthn answer above its maximum size is 422 and does not echo the input", async () => {
    const padding = "a".repeat(WEBAUTHN_JSON_BYTES);
    const oversized = await post(
      internalApi(testDeps()),
      "/me/passkeys",
      JSON.stringify({ ceremony: "c", response: { blob: padding } }),
    );
    expect(oversized.status).toBe(422);
    expect(JSON.stringify(await problemOf(oversized))).toBe(
      JSON.stringify({
        type: "about:blank",
        title: "Unprocessable Content",
        status: 422,
        code: "invalid_request",
      }),
    );
    const fitting = "a".repeat(WEBAUTHN_JSON_BYTES - Buffer.byteLength('{"blob":""}'));
    expect(Buffer.byteLength(JSON.stringify({ blob: fitting }))).toBeLessThanOrEqual(WEBAUTHN_JSON_BYTES);
    expect(Buffer.byteLength(JSON.stringify({ ceremony: "c", response: { blob: fitting } }))).toBeLessThan(
      MAX_REQUEST_BODY_BYTES,
    );
    const allowed = await post(
      internalApi(testDeps({ sessions: { current: async () => null } })),
      "/me/passkeys",
      JSON.stringify({ ceremony: "c", response: { blob: fitting } }),
    );
    expect(allowed.status).toBe(401);
  });

  test("a ceremony that could change the Cookie header is 422 and reaches no passkey", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: { may: async () => "allow" as const },
      }),
    );
    for (const ceremony of ["a;b", "a\nb", "a\rb", "a b", "a,b", "a\\b", 'a"b']) {
      const response = await post(app, "/me/passkeys", JSON.stringify({ ceremony, response: {} }));
      expect({
        ceremony,
        status: response.status,
        code: ((await problemOf(response)) as { code: string }).code,
      }).toEqual({
        ceremony,
        status: 422,
        code: "invalid_request",
      });
    }
  });
});

describe("the caller's signed-in browsers", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  const routes = [
    ["GET", "/me/sessions"],
    ["DELETE", "/me/sessions/x"],
    ["DELETE", "/me/sessions"],
  ] as const;
  const send = (app: ReturnType<typeof internalApi>, [method, path]: (typeof routes)[number]) =>
    app.handle(new Request(`http://backend${path}`, { method }));

  test("every route asks to manage the caller's own account's security, and a refusal reaches no session", async () => {
    for (const [decision, status, code] of [
      ["deny", 403, "forbidden"],
      ["unavailable", 503, "authorization_unavailable"],
    ] as const) {
      const asked: unknown[] = [];
      // testDeps' sessions.list and sessions.end fail the test if called, so reaching one fails here.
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
    const app = internalApi(testDeps({ sessions: { current: async () => null } }));
    for (const route of routes) expect((await send(app, route)).status).toBe(401);
  });

  test("signing out every other browser needs a fresh confirmation first", async () => {
    for (const [gate, status, code, ended] of [
      ["passkey_required", 403, "passkey_required", 0],
      ["sign_in_again", 403, "sign_in_again", 0],
      ["no_session", 401, "no_session", 0],
      [null, 204, undefined, 1],
    ] as const) {
      let calls = 0;
      const app = internalApi(
        testDeps({
          sessions: {
            current: async () => ({ did: ME, expiresAt: new Date() }),
            endOthers: async () => {
              calls += 1;
              return { ended: ["other"] };
            },
          },
          passkeys: { gate: async () => gate },
          authorizer: { may: async () => "allow" },
        }),
      );
      const response = await send(app, ["DELETE", "/me/sessions"]);
      expect([response.status, calls]).toEqual([status, ended]);
      if (code !== undefined) expect(((await problemOf(response)) as { code: string }).code).toBe(code);
    }
  });
});

describe("downloading the caller's data", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  const app = (passkeys: Partial<Pick<PasskeysPort, "gate" | "takeStepUp">>, gathered: { count: number }) =>
    internalApi(
      testDeps({
        sessions: { current: async () => ({ did: ME, expiresAt: new Date() }) },
        authorizer: { may: async () => "allow" },
        passkeys: { gate: async () => null, takeStepUp: async () => null, ...passkeys },
        exportOf: async () => {
          gathered.count += 1;
          return "no_session";
        },
      }),
    );
  const download = (api: ReturnType<typeof app>) => api.handle(new Request("http://backend/me/export"));

  test("a confirmation comes first, and a refusal gathers nothing", async () => {
    for (const [gate, status, code] of [
      ["passkey_required", 403, "passkey_required"],
      ["sign_in_again", 403, "sign_in_again"],
      ["no_session", 401, "no_session"],
    ] as const) {
      const gathered = { count: 0 };
      const response = await download(app({ gate: async () => gate }, gathered));
      expect([response.status, gathered.count]).toEqual([status, 0]);
      expect(((await problemOf(response)) as { code: string }).code).toBe(code);
    }
  });

  test("the confirmation is used up before anything is gathered, and one already used is refused", async () => {
    const gathered = { count: 0 };
    let taken = 0;
    const api = app({ takeStepUp: async () => (++taken === 1 ? null : "passkey_required") }, gathered);
    expect((await download(api)).status).toBe(401);
    const again = await download(api);
    expect([again.status, gathered.count, taken]).toEqual([403, 1, 2]);
    expect(((await problemOf(again)) as { code: string }).code).toBe("passkey_required");
  });

  test("a confirmation store that does not answer fails closed and gathers nothing", async () => {
    for (const passkeys of [
      {
        gate: async () => {
          throw new Error("down");
        },
      },
      {
        takeStepUp: async () => {
          throw new Error("down");
        },
      },
    ]) {
      const gathered = { count: 0 };
      const response = await download(app(passkeys, gathered));
      expect([response.status, gathered.count]).toEqual([500, 0]);
    }
  });
});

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

describe("deleting the caller's account", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  const signedIn = {
    current: async () => ({ did: ME, expiresAt: new Date() }),
  };
  const remove = (app: ReturnType<typeof internalApi>, headers: Record<string, string> = {}, search = "") =>
    app.handle(
      new Request(`http://backend/me/account${search}`, {
        method: "DELETE",
        headers,
      }),
    );

  test("asks to delete the caller's own account, and a refusal deletes nothing", async () => {
    for (const [decision, status, code] of [
      ["deny", 403, "forbidden"],
      ["unavailable", 503, "authorization_unavailable"],
    ] as const) {
      const asked: unknown[] = [];
      // testDeps' accounts.delete fails the test if called, so reaching it fails here.
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: {
            may: async (_principal, action, resource) => {
              asked.push({ action, resource });
              return decision;
            },
          },
        }),
      );
      const response = await remove(app);
      expect([response.status, ((await problemOf(response)) as { code: string }).code]).toEqual([status, code]);
      expect(asked).toEqual([{ action: "delete", resource: { kind: "account", id: ME } }]);
    }
  });

  test("without a session it is 401 before the authorizer is asked", async () => {
    const app = internalApi(testDeps({ sessions: { current: async () => null } }));
    const response = await remove(app);
    expect([response.status, ((await problemOf(response)) as { code: string }).code]).toEqual([401, "no_session"]);
  });

  test("each outcome is its answer, and the session's headers reach Better Auth", async () => {
    for (const [outcome, status, code] of [
      ["ok", 204, undefined],
      ["no_session", 401, "no_session"],
      ["failed", 503, "failed"],
    ] as const) {
      const seen: (string | null)[] = [];
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: { may: async () => "allow" },
          passkeys: { gate: async () => null, takeStepUp: async () => null },
          accounts: {
            delete: async (headers) => {
              seen.push(headers.get("authorization"));
              return outcome;
            },
          },
        }),
      );
      const response = await remove(app, { authorization: "Bearer t.s" });
      expect(seen).toEqual(["Bearer t.s"]);
      expect(response.status).toBe(status);
      if (code === undefined) expect(await response.text()).toBe("");
      else {
        expect(response.headers.get("content-type")).toBe("application/problem+json");
        expect(((await problemOf(response)) as { code: string }).code).toBe(code);
      }
    }
  });

  test("a member confirms first, or signs in again when they have no way to confirm", async () => {
    for (const [gate, status, code] of [
      ["passkey_required", 403, "passkey_required"],
      ["sign_in_again", 403, "sign_in_again"],
      ["no_session", 401, "no_session"],
      [null, 204, undefined],
    ] as const) {
      let cleared = 0;
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: { may: async () => "allow" },
          passkeys: { gate: async () => gate, takeStepUp: async () => null },
          clearRecords: async () => {
            cleared += 1;
            return "ok";
          },
          accounts: { delete: async () => "ok" },
          deletionRequests: { ...testDeps().deletionRequests, deleteWith: async () => ({ ok: false, reason: "none" }) },
        }),
      );
      const response = await remove(app, {}, "?records=delete");
      expect([response.status, cleared]).toEqual([status, gate === null ? 1 : 0]);
      if (code !== undefined) expect(((await problemOf(response)) as { code: string }).code).toBe(code);
    }
  });

  test("a member who cannot confirm deletes with a request once it has waited, and is told by mail", async () => {
    for (const [taken, status, code, deletes] of [
      [{ ok: false, reason: "none" }, 403, "passkey_required", 0],
      [{ ok: false, reason: "waiting" }, 403, "deletion_waiting", 0],
      [{ ok: false, reason: "sign_in_again" }, 403, "sign_in_again", 0],
      [{ ok: false, reason: "no_session" }, 401, "no_session", 0],
      [{ ok: true, email: "me@example.com" }, 204, undefined, 1],
      [{ ok: true, email: null }, 204, undefined, 1],
    ] as const) {
      let deleted = 0;
      const told: string[] = [];
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: { may: async () => "allow" },
          passkeys: { gate: async () => "passkey_required", takeStepUp: async () => "passkey_required" },
          accounts: {
            delete: async () => {
              deleted += 1;
              return "ok";
            },
          },
          deletionRequests: {
            ...testDeps().deletionRequests,
            deleteWith: async (_headers, work) => (taken.ok ? { ...taken, result: await work() } : taken),
            tellDeleted: async (email) => void told.push(email),
          },
        }),
      );
      const response = await remove(app);
      expect([response.status, deleted]).toEqual([status, deletes]);
      if (code !== undefined) expect(((await problemOf(response)) as { code: string }).code).toBe(code);
      expect(told).toEqual(taken.ok && taken.email !== null ? [taken.email] : []);
    }
  });

  test("a deletion that erases nothing answers 503 and tells nobody", async () => {
    for (const records of ["failed", "session_ended"] as const) {
      const told: string[] = [];
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: { may: async () => "allow" },
          passkeys: { gate: async () => "passkey_required", takeStepUp: async () => "passkey_required" },
          clearRecords: async () => records,
          deletionRequests: {
            ...testDeps().deletionRequests,
            deleteWith: async (_headers, work) => ({ ok: true, email: "me@example.com", result: await work() }),
            tellDeleted: async (email) => void told.push(email),
          },
        }),
      );
      const response = await remove(app, {}, "?records=delete");
      expect(response.status).toBe(records === "failed" ? 503 : 401);
      expect(((await problemOf(response)) as { code: string }).code).toBe(
        records === "failed" ? "records_failed" : "no_session",
      );
      expect(told).toEqual([]);
    }
  });

  test("a deletion request is asked for, read and cancelled as the caller", async () => {
    const times = {
      requestedAt: new Date("2026-12-14T23:00:00Z"),
      deletableFrom: new Date("2026-12-17T23:00:00Z"),
      expiresAt: new Date("2026-12-24T23:00:00Z"),
    };
    const iso = {
      requestedAt: "2026-12-14T23:00:00.000Z",
      deletableFrom: "2026-12-17T23:00:00.000Z",
      expiresAt: "2026-12-24T23:00:00.000Z",
    };
    const asked: unknown[] = [];
    let pending: typeof times | null = null;
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: {
          may: async (_principal, action, resource) => {
            asked.push({ action, resource });
            return "allow";
          },
        },
        deletionRequests: {
          ...testDeps().deletionRequests,
          current: async () => pending,
          request: async () => {
            const created = pending === null;
            pending = times;
            return { ok: true, created, request: times };
          },
          cancel: async () => {
            const had = pending !== null;
            pending = null;
            return had ? "ok" : "not_found";
          },
        },
      }),
    );
    const call = (method: string) => app.handle(new Request("http://backend/me/account/deletion-request", { method }));
    const none = (await (await call("GET")).json()) as Record<string, unknown>;
    expect(none["request"]).toBeNull();
    expect(none["waitS"]).toBe(72 * 60 * 60);
    expect(none["windowS"]).toBe(7 * 24 * 60 * 60);
    expect((none["deleted"] as string[]).length).toBeGreaterThan(0);
    expect((none["kept"] as string[]).length).toBeGreaterThan(0);
    const first = await call("POST");
    expect([first.status, await first.json()]).toEqual([201, iso]);
    const again = await call("POST");
    expect([again.status, await again.json()]).toEqual([200, iso]);
    expect(((await (await call("GET")).json()) as Record<string, unknown>)["request"]).toEqual(iso);
    expect((await call("DELETE")).status).toBe(204);
    const gone = await call("DELETE");
    expect([gone.status, ((await problemOf(gone)) as { code: string }).code]).toEqual([404, "not_found"]);
    expect(new Set(asked.map((a) => JSON.stringify(a)))).toEqual(
      new Set([JSON.stringify({ action: "delete", resource: { kind: "account", id: ME } })]),
    );
  });

  test("a deletion request refused is its problem", async () => {
    for (const [reason, status] of [
      ["sign_in_again", 403],
      ["not_needed", 403],
      ["no_session", 401],
    ] as const) {
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: { may: async () => "allow" },
          deletionRequests: { ...testDeps().deletionRequests, request: async () => ({ ok: false, reason }) },
        }),
      );
      const response = await app.handle(new Request("http://backend/me/account/deletion-request", { method: "POST" }));
      expect([response.status, ((await problemOf(response)) as { code: string }).code]).toEqual([status, reason]);
    }
  });

  test("the deletion request routes need a session and the caller's own account, and a refusal reaches no request", async () => {
    // testDeps' deletion requests fail the test if called, so reaching one fails here.
    const call = (app: ReturnType<typeof internalApi>, method: string) =>
      app.handle(new Request("http://backend/me/account/deletion-request", { method }));
    for (const [deps, status, code] of [
      [{ sessions: { current: async () => null } }, 401, "no_session"],
      [{ sessions: signedIn, authorizer: { may: async () => "deny" as const } }, 403, "forbidden"],
      [
        { sessions: signedIn, authorizer: { may: async () => "unavailable" as const } },
        503,
        "authorization_unavailable",
      ],
    ] as const) {
      const app = internalApi(testDeps(deps));
      for (const method of ["GET", "POST", "DELETE"]) {
        const response = await call(app, method);
        expect({
          method,
          status: response.status,
          code: ((await problemOf(response)) as { code: string }).code,
        }).toEqual({ method, status, code });
      }
    }
  });

  test("a deletion confirmation works once, so a retry after a failure asks for a new one", async () => {
    const confirmations = new Set(["Bearer t.s"]);
    let deletes = 0;
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: { may: async () => "allow" },
        passkeys: {
          gate: async () => null,
          takeStepUp: async (headers) =>
            confirmations.delete(headers.get("authorization") ?? "") ? null : "passkey_required",
        },
        accounts: {
          delete: async () => {
            deletes += 1;
            return "failed";
          },
        },
      }),
    );
    const first = await remove(app, { authorization: "Bearer t.s" });
    const second = await remove(app, { authorization: "Bearer t.s" });
    expect([first.status, second.status, deletes]).toEqual([503, 403, 1]);
    expect(((await problemOf(second)) as { code: string }).code).toBe("passkey_required");
  });

  test("a session that ends before its confirmation is taken is 401 and deletes nothing", async () => {
    let deletes = 0;
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: { may: async () => "allow" },
        passkeys: { gate: async () => null, takeStepUp: async () => "no_session" },
        accounts: {
          delete: async () => {
            deletes += 1;
            return "ok";
          },
        },
      }),
    );
    const response = await remove(app);
    expect([response.status, deletes]).toEqual([401, 0]);
  });

  test("only the caller's own records are cleared, whatever the request names", async () => {
    const cleared: Did[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: { may: async () => "allow" },
        passkeys: { gate: async () => null, takeStepUp: async () => null },
        clearRecords: async (did) => {
          cleared.push(did);
          return "ok";
        },
        accounts: { delete: async () => "ok" },
      }),
    );
    const other = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
    expect((await remove(app, {}, `?records=delete&did=${other}&actor=${other}`)).status).toBe(204);
    expect(cleared).toEqual([ME]);
  });

  test("records=delete clears the member's PDS first, and a failure there deletes nothing", async () => {
    for (const [cleared, status, code, deleted] of [
      ["ok", 204, undefined, 1],
      ["failed", 503, "records_failed", 0],
      ["session_ended", 401, "no_session", 0],
    ] as const) {
      const asked: string[] = [];
      let deletes = 0;
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: { may: async () => "allow" },
          passkeys: { gate: async () => null, takeStepUp: async () => null },
          clearRecords: async (did) => {
            asked.push(did);
            return cleared;
          },
          accounts: {
            delete: async () => {
              deletes += 1;
              return "ok";
            },
          },
        }),
      );
      const response = await remove(app, {}, "?records=delete");
      expect([response.status, asked.length, deletes]).toEqual([status, 1, deleted]);
      if (code !== undefined) expect(((await problemOf(response)) as { code: string }).code).toBe(code);
    }
  });

  test("a cookie from another origin is refused before anything runs", async () => {
    const response = await remove(internalApi(testDeps()), {
      cookie: "x=1",
      origin: "https://evil.example",
    });
    expect([response.status, ((await problemOf(response)) as { code: string }).code]).toEqual([
      403,
      "untrusted_origin",
    ]);
  });
});

describe("the caller's notification inbox", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  const signedIn = {
    current: async () => ({ did: ME, expiresAt: new Date() }),
  };
  const allowed = { may: async () => "allow" as const };
  const FIRST = "00000000-0000-4000-8000-000000000001" as NotificationId;
  const SECOND = "00000000-0000-4000-8000-000000000002" as NotificationId;
  const SENT = new Date("2026-11-28T06:30:25.000Z");
  const routes = [
    ["GET", "/me/notifications", undefined, "read_notifications"],
    ["POST", "/me/notifications/seen", { upTo: FIRST }, "manage_notifications"],
    ["POST", "/me/notifications/dismissals", { ids: [FIRST] }, "manage_notifications"],
    ["POST", "/me/notifications/dismissals", { upTo: FIRST }, "manage_notifications"],
  ] as const;
  const send = (app: ReturnType<typeof internalApi>, method: string, path: string, body?: unknown) =>
    app.handle(
      new Request(`http://backend${path}`, {
        method,
        ...(body === undefined
          ? {}
          : {
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            }),
      }),
    );

  test("every route asks about the caller's own account, and a refusal reaches no inbox", async () => {
    for (const [decision, status, code] of [
      ["deny", 403, "forbidden"],
      ["unavailable", 503, "authorization_unavailable"],
    ] as const) {
      const asked: unknown[] = [];
      // testDeps' notifications fail the test if called, so reaching one fails here.
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: {
            may: async (_principal, action, resource) => {
              asked.push({ action, resource });
              return decision;
            },
          },
        }),
      );
      for (const [method, path, body] of routes) {
        const response = await send(app, method, path, body);
        expect({
          path,
          status: response.status,
          code: ((await problemOf(response)) as { code: string }).code,
        }).toEqual({ path, status, code });
      }
      expect(asked).toEqual(
        routes.map(([, , , action]) => ({
          action,
          resource: { kind: "account", id: ME },
        })),
      );
    }
  });

  test("without a session, every route is 401 before the authorizer is asked", async () => {
    const app = internalApi(testDeps({ sessions: { current: async () => null } }));
    for (const [method, path, body] of routes) expect((await send(app, method, path, body)).status).toBe(401);
  });

  test("the list is the newest page, with a cursor only when older entries exist", async () => {
    const limits: number[] = [];
    const entries = [
      {
        id: FIRST,
        reason: "sign_in",
        topic: null,
        text: null,
        plugin: null,
        place: null,
        sentAt: SENT,
        seen: false,
      },
      {
        id: SECOND,
        reason: "sign_in",
        topic: null,
        text: null,
        plugin: null,
        place: null,
        sentAt: SENT,
        seen: true,
      },
    ] as const;
    for (const more of [true, false]) {
      limits.length = 0;
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: allowed,
          notifications: {
            list: async (_headers, limit) => {
              limits.push(limit);
              return { ok: true, list: { entries, count: 1, more } };
            },
          },
        }),
      );
      const response = await send(app, "GET", "/me/notifications?limit=2");
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        data: entries.map((entry) => ({
          ...entry,
          sentAt: SENT.toISOString(),
        })),
        count: 1,
        ...(more ? { cursor: SECOND } : {}),
      });
      expect((await send(app, "GET", "/me/notifications")).status).toBe(200);
      expect(limits).toEqual([2, PAGE_LIMIT]);
    }
  });

  test("the cursor is passed back to the inbox, and one that is not a UUID never reaches it", async () => {
    const afters: (string | undefined)[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        notifications: {
          list: async (_headers, _limit, after) => {
            afters.push(after);
            return { ok: true, list: { entries: [], count: 0, more: false } };
          },
        },
      }),
    );
    expect((await send(app, "GET", `/me/notifications?cursor=${SECOND}`)).status).toBe(200);
    expect((await send(app, "GET", "/me/notifications?cursor=nope")).status).toBe(422);
    expect(afters).toEqual([SECOND]);
  });

  test("a limit outside 1 to the page size never reaches the inbox", async () => {
    const app = internalApi(testDeps({ sessions: signedIn, authorizer: allowed }));
    for (const limit of [0, PAGE_LIMIT + 1, "x"]) {
      const response = await send(app, "GET", `/me/notifications?limit=${limit}`);
      expect({ limit, status: response.status }).toEqual({
        limit,
        status: 422,
      });
    }
  });

  test("seen and dismissals answer 204 and reach the matching operation", async () => {
    const calls: unknown[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        notifications: {
          markSeen: async (_headers, upTo) => {
            calls.push(["markSeen", upTo]);
            return { ok: true };
          },
          dismiss: async (_headers, ids) => {
            calls.push(["dismiss", ids]);
            return { ok: true };
          },
          dismissUpTo: async (_headers, upTo) => {
            calls.push(["dismissUpTo", upTo]);
            return { ok: true };
          },
        },
      }),
    );
    for (const [method, path, body] of routes.slice(1)) {
      const response = await send(app, method, path, body);
      expect({ path, status: response.status }).toEqual({ path, status: 204 });
    }
    expect(calls).toEqual([
      ["markSeen", FIRST],
      ["dismiss", [FIRST]],
      ["dismissUpTo", FIRST],
    ]);
  });

  test("a body that is not one of the two shapes never reaches the inbox", async () => {
    const app = internalApi(testDeps({ sessions: signedIn, authorizer: allowed }));
    for (const [path, body] of [
      ["/me/notifications/seen", {}],
      ["/me/notifications/seen", { upTo: "not-a-uuid" }],
      ["/me/notifications/dismissals", {}],
      ["/me/notifications/dismissals", { ids: [] }],
      ["/me/notifications/dismissals", { ids: ["not-a-uuid"] }],
      ["/me/notifications/dismissals", { ids: Array.from({ length: PAGE_LIMIT + 1 }, () => FIRST) }],
    ] as const) {
      const response = await send(app, "POST", path, body);
      expect({ path, body, status: response.status }).toEqual({
        path,
        body,
        status: 422,
      });
      expect(((await problemOf(response)) as { code: string }).code).toBe("invalid_request");
    }
  });

  test("a dismissal naming both ids and upTo deletes only the named ids", async () => {
    // Elysia drops the key the matched shape does not name, so `upTo` never widens a dismissal of named ids.
    const calls: unknown[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        notifications: {
          dismiss: async (_headers, ids) => {
            calls.push(["dismiss", ids]);
            return { ok: true };
          },
        },
      }),
    );
    const response = await send(app, "POST", "/me/notifications/dismissals", {
      ids: [FIRST],
      upTo: SECOND,
    });
    expect(response.status).toBe(204);
    expect(calls).toEqual([["dismiss", [FIRST]]]);
  });

  test("a session gone by the time the inbox reads it is 401, and an id the inbox refuses is 422", async () => {
    for (const [reason, status, code] of [
      ["no_session", 401, "no_session"],
      ["invalid", 422, "invalid_request"],
    ] as const) {
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: allowed,
          notifications: {
            markSeen: async () => ({ ok: false, reason }),
            dismissUpTo: async () => ({ ok: false, reason }),
          },
        }),
      );
      for (const [path, body] of [
        ["/me/notifications/seen", { upTo: FIRST }],
        ["/me/notifications/dismissals", { upTo: FIRST }],
      ] as const) {
        const response = await send(app, "POST", path, body);
        expect({ path, status: response.status }).toEqual({ path, status });
        expect(((await problemOf(response)) as { code: string }).code).toBe(code);
      }
    }
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        notifications: {
          list: async () => ({ ok: false, reason: "no_session" }),
          dismiss: async () => ({ ok: false, reason: "no_session" }),
        },
      }),
    );
    expect((await send(app, "GET", "/me/notifications")).status).toBe(401);
    expect(
      (
        await send(app, "POST", "/me/notifications/dismissals", {
          ids: [FIRST],
        })
      ).status,
    ).toBe(401);
  });
});

describe("route access", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  const bodyFor: Record<string, unknown> = {
    "POST /auth/sign-in/atproto": { handle: "alice.example.com", nonce: NONCE },
    "POST /auth/sign-up/atproto": { nonce: NONCE },
    "POST /auth/sign-in/atproto/callback": {
      query: "code=x&state=y",
      nonce: NONCE,
    },
    "PATCH /me/profile": { displayName: "Alice" },
    "PATCH /me/page": { visibility: "public" },
    "POST /xrpc/com.atproto.space.confirmRegistration": { space: "at:space/x", token: "t", challenge: "c" },
    "POST /xrpc/com.atproto.space.notifySpaceUpdate": { space: "at:space/x", token: "t", update: {} },
    "PUT /me/legal": { terms: "2026-12-01", privacy: "2026-12-01" },
    "PATCH /me/preferences": { friendRequests: "anyone" },
    "PATCH /me/notification-settings": { changes: [{ source: "people", show: false }] },
    "PATCH /me/style": { accent: "blue" },
    "POST /me/inbox/answers": {
      did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa",
      kind: "follow",
      answer: "approved",
    },
    "POST /reports": {
      subject: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb",
      reason: "spam",
    },
    "POST /me/link-previews": { uri: "https://news.example/a" },
    "POST /me/bookmarks": {
      subject: "at://did:plc:bbbbbbbbbbbbbbbbbbbbbbbb/sh.unset.actor.page/self",
    },
    "POST /visitor-reports": { subject: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb", reason: "spam" },
    "POST /communities": { name: "riders", displayName: "Riders" },
    "PUT /me/discoverability": { searchEngines: true, aiSearch: false },
    "PUT /me/plugins/:name": { operations: [], author: "did:web:unset.sh" },
    "PUT /me/plugins/:name/settings": { values: {} },
    "POST /me/plugins/:name/invoke": { input: null },
    "PATCH /me/page/documents": { documents: [] },
    "PATCH /communities/:actor/tabs/:tab/documents": { documents: [] },
    "PATCH /communities/:actor": { joinPolicy: "open" },
    "PUT /communities/:actor/avatar": { draft: "8f9c2b1e-3d4a-4b5c-9e6f-7a8b9c0d1e2f" },
    "PUT /communities/:actor/join-form": { rules: [], questions: [] },
    "PUT /me/page/cards/:rkey/visibility": {
      cid: "bafyreicid",
      visibility: null,
    },
    "POST /me/passkeys": { ceremony: "c", response: {} },
    "PATCH /me/passkeys/:id": { name: "Key" },
    "POST /me/passkey-assertions": { ceremony: "c", response: {} },
    "PUT /me/authenticator": { code: "123456" },
    "POST /me/security-email-registrations": { email: "a@example.com" },
    "PUT /me/security-email": { code: "123456" },
    "POST /me/confirmations": { method: "authenticator", code: "123456" },
    "POST /me/notifications/seen": {
      upTo: "00000000-0000-4000-8000-000000000001",
    },
    "POST /me/notifications/dismissals": {
      ids: ["00000000-0000-4000-8000-000000000001"],
    },
    "POST /me/images": PICTURE,
    "POST /me/images/from-library": {
      rkey: "3jzfcijpj2z2a",
      cid: "bafyreicidcidcid",
    },
    "POST /me/pictures": { draft: "00000000-0000-4000-8000-000000000001" },
    "POST /me/chat/tickets": { state: "S".repeat(43) },
    "POST /chat-door/contacts": { envelope: "a.b" },
    "POST /chat-door/names": { envelope: "a.b" },
    "POST /chat-door/devices/end": { envelope: "a.b" },
    "POST /chat-door/passkeys": { envelope: "a.b" },
    "POST /chat-door/passkeys/verify": {
      envelope: "a.b",
      assertion: {
        id: "AA",
        rawId: "AA",
        type: "public-key",
        response: {
          clientDataJSON: "AA",
          authenticatorData: "AA",
          signature: "AA",
        },
        clientExtensionResults: {},
      },
    },
    "POST /chat-door/setup": { envelope: "a.b" },
    "POST /chat-door/blocks": { envelope: "a.b" },
    "POST /chat-door/reports": { envelope: "a.b", reason: "spam", earlier: [] },
    "POST /chat-door/space-copies/status": { envelope: "a.b" },
    "POST /chat-door/space-copies": {
      envelope: "a.b",
      file: "AAAA",
      keyCount: 1,
    },
    "POST /chat-door/space-copies/read": { envelope: "a.b" },
    "POST /chat-door/media/delete": { envelope: "a.b" },
    "POST /me/agent-consents": { oauth_query: "client_id=x", accept: true },
    "POST /internal/plugin-worker/session": { envelope: "a.b" },
    "POST /internal/plugin-worker/run": { id: "1-0" },
  };
  const call = (app: ReturnType<typeof internalApi>, route: string) => {
    const [method, path] = route.split(" ") as [string, string];
    return app.handle(
      new Request(
        `http://backend${path
          .replaceAll(":id", "01")
          .replaceAll(":rkey", "3jzfcijpj2z2a")
          .replaceAll(":actor", "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa")
          .replaceAll(":did", "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa")
          .replaceAll(":kind", "follow")
          .replaceAll(":name", "hello")
          .replaceAll(":key", "a".repeat(32))
          .replace(":file", "bafyfile")}${route === "GET /me/agent-requests" ? "?oauth_query=client_id%3Dx" : ""}`,
        {
          method,
          ...requestBody(bodyFor[route]),
        },
      ),
    );
  };

  // What each route declared through the authz macros (server/http/route-guards.ts).
  const ROUTE_AUTHZ = routeAuthz(internalApi(testDeps()));

  test("every route says what it needs", () => {
    const undeclared = Object.entries(ROUTE_AUTHZ).filter(([, need]) => need === undefined);
    expect(undeclared).toEqual([]);
  });

  test("a throwing check is no decision: 503, and nothing after it runs", async () => {
    // testDeps leaves the PDS, the page store, passkeys and the session list unset, so one of them being reached
    // throws and the answer would be 500. The message must not leave the process either.
    const leaked = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
    const app = internalApi(
      testDeps({
        sessions: { current: async () => ({ did: ME, expiresAt: new Date() }) },
        authorizer: {
          may: async () => {
            throw new Error(`no answer ${leaked}`);
          },
        },
      }),
    );
    for (const [route, access] of Object.entries(ROUTE_AUTHZ)) {
      if (access === "public" || access === "caller" || access === "worker") continue;
      const response = await call(app, route);
      expect(response.headers.get("content-type")).toBe("application/problem+json");
      const text = await response.text();
      expect(text).not.toContain(leaked);
      expect({
        route,
        status: response.status,
        body: JSON.parse(text) as unknown,
      }).toEqual({
        route,
        status: 503,
        body: {
          type: "about:blank",
          title: "Service Unavailable",
          status: 503,
          code: "authorization_unavailable",
        },
      });
    }
  });

  test("each handler asks for what its entry declares, and a public, caller or worker route never asks", async () => {
    const asked: { action: string; resource: { kind: string; id: string } }[] = [];
    const app = internalApi(
      testDeps({
        sessions: { current: async () => ({ did: ME, expiresAt: new Date() }) },
        authorizer: {
          may: async (_principal, action, resource) => {
            asked.push({
              action,
              resource: { kind: resource.kind, id: resource.id },
            });
            return "deny";
          },
        },
      }),
    );
    for (const [route, access] of Object.entries(ROUTE_AUTHZ)) {
      asked.length = 0;
      const response = await call(app, route);
      if (access === undefined || access === "public" || access === "caller" || access === "worker") {
        expect({ route, asked }).toEqual({ route, asked: [] });
        continue;
      }
      expect(response.status).toBe(403);
      expect({ route, asked }).toEqual({
        route,
        asked: [
          {
            action: access.action,
            resource: { kind: access.resource, id: ME },
          },
        ],
      });
    }
  });

  // Each module's routes are mounted under the origin gate (internal-api.ts), so a module cannot leave it out.
  test("every route refuses a cookie from another origin before it runs", async () => {
    const app = internalApi(testDeps());
    for (const route of Object.keys(ROUTE_AUTHZ)) {
      const [method, path] = route.split(" ") as [string, string];
      const body = bodyFor[route];
      // Parameters that pass their route's schema, so the request reaches the origin check.
      const sample = path
        .replace(":actor", "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa")
        .replace(":did", "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa")
        .replace(":kind", "follow")
        .replace(":rkey", "3jzfcijpj2z2i")
        .replace(":file", "bafyfile")
        .replace(":name", "hello")
        .replace(":key", "a".repeat(32))
        .replace(":tab", "public")
        .replace(":cid", "bafyreihldkhcwijkde7gx4rpkkuw7pl6lbyu5gieunyc7ihactn5bkd2nm")
        .concat(route === "GET /search/web" ? "?q=x" : "")
        .concat(
          route === "GET /search/media"
            ? "?" +
                new URLSearchParams({
                  path: "/image?url=https://example.com/a&h=" + "a".repeat(64),
                }).toString()
            : "",
        )
        .concat(route === "GET /discoverable-profiles" ? "?for=ai-search" : "")
        .concat(route === "GET /me/agent-requests" ? "?oauth_query=client_id%3Dx" : "");
      const response = await app.handle(
        new Request(`http://backend${sample}`, {
          method,
          ...requestBody(body),
          headers: {
            cookie: "x=1",
            origin: "https://evil.example",
            ...requestBody(body).headers,
          },
        }),
      );
      expect({ route, status: response.status }).toEqual({
        route,
        status: 403,
      });
      expect(((await problemOf(response)) as { code: string }).code).toBe("untrusted_origin");
    }
  });
});

describe("a picture upload", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  const signedIn = {
    current: async () => ({ did: ME, expiresAt: new Date() }),
  };
  const allowed = { may: async () => "allow" as const };
  const DRAFT = {
    id: "11111111-1111-4111-8111-111111111111",
    width: 640,
    height: 480,
  };
  const upload = (app: ReturnType<typeof internalApi>, bytes: Uint8Array = PICTURE) =>
    app.handle(
      new Request("http://backend/me/images", {
        method: "POST",
        ...requestBody(bytes),
      }),
    );
  const codeOf = async (response: Response) => ((await problemOf(response)) as { code: string }).code;

  test("becomes_a_draft_for_the_session_did_from_the_exact_bytes", async () => {
    const seen: { did: Did; bytes: number[] }[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        images: {
          open: true,
          upload: async (did, bytes) => {
            seen.push({ did, bytes: [...bytes] });
            return { ok: true, draft: DRAFT };
          },
        },
      }),
    );
    const response = await upload(app);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual(DRAFT);
    expect(seen).toEqual([{ did: ME, bytes: [...PICTURE] }]);
  });

  test("a_new_member_past_today_s_uploads_is_refused_before_reading_and_a_busy_worker_gives_the_upload_back", async () => {
    const refunded: string[] = [];
    const app = (answer: "ok" | "limited" | "unavailable", code?: "busy" | "refused") =>
      internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: allowed,
          trust: {
            ...testDeps().trust,
            allow: async () => answer,
            refund: async (_did, action) => void refunded.push(action),
          },
          images: {
            open: true,
            upload: async () => (code === undefined ? expect.unreachable() : { ok: false, code }),
          },
        }),
      );
    const limited = await upload(app("limited"));
    expect([limited.status, await codeOf(limited)]).toEqual([429, "new_member_limit"]);
    const unknown = await upload(app("unavailable"));
    expect([unknown.status, await codeOf(unknown)]).toEqual([503, "trust_unavailable"]);
    expect((await upload(app("ok", "refused"))).status).toBe(422);
    expect(refunded).toEqual([]);
    expect((await upload(app("ok", "busy"))).status).toBe(503);
    expect(refunded).toEqual(["upload"]);
  });

  test("a_deployment_that_takes_no_uploads_refuses_before_reading_the_picture", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        images: { open: false },
      }),
    );
    const response = await upload(app);
    expect(response.status).toBe(403);
    expect(await codeOf(response)).toBe("uploads_off");
  });

  test("an_empty_body_is_no_picture", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        images: { open: true },
      }),
    );
    expect((await upload(app, new Uint8Array(0))).status).toBe(422);
  });

  test("each_refusal_is_its_status_and_code", async () => {
    const cases = [
      ["refused", 422],
      ["unsupported", 422],
      ["animated", 422],
      ["unreadable", 422],
      ["too_detailed", 422],
      ["too_large", 413],
      ["too_many", 429],
      ["busy", 503],
      ["unavailable", 503],
      ["uploads_off", 403],
    ] as const;
    for (const [code, status] of cases) {
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: allowed,
          images: { open: true, upload: async () => ({ ok: false, code }) },
        }),
      );
      const response = await upload(app);
      expect({
        code,
        status: response.status,
        body: await codeOf(response),
      }).toEqual({ code, status, body: code });
    }
  });

  test("a_second_upload_while_one_runs_is_busy_and_the_first_still_lands", async () => {
    let finish: (value: { ok: true; draft: typeof DRAFT }) => void = () => {};
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        images: {
          open: true,
          upload: () => new Promise((done) => (finish = done)),
        },
      }),
    );
    const first = upload(app);
    await Bun.sleep(5);
    const second = await upload(app);
    expect(second.status).toBe(503);
    expect(await codeOf(second)).toBe("busy");
    finish({ ok: true, draft: DRAFT });
    expect((await first).status).toBe(201);
  });
});

describe("a library image", () => {
  const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
  const RKEY = "3jzfcijpj2z2i";
  const VERSION = "bafyreihldkhcwijkde7gx4rpkkuw7pl6lbyu5gieunyc7ihactn5bkd2nm";
  const FILE = new Uint8Array([82, 73, 70, 70, 8, 0, 0, 0, 87, 69, 66, 80]);
  const read = (app: ReturnType<typeof internalApi>, path = `/users/${DID}/images/${RKEY}/${VERSION}`) =>
    app.handle(new Request(`http://backend${path}`));

  test("answers_the_file_bytes_for_its_address_with_no_session", async () => {
    const asked: string[][] = [];
    const app = internalApi(
      testDeps({
        libraryImages: {
          read: async (did, rkey, cid) => {
            asked.push([did, rkey, cid]);
            return { ok: true, bytes: FILE };
          },
        },
      }),
    );
    const response = await read(app);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/octet-stream");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(FILE);
    expect(asked).toEqual([[DID, RKEY, VERSION]]);
  });

  test("each_failure_is_its_status_and_code", async () => {
    const cases = [
      ["not_found", 404, "not_found"],
      ["failed", 502, "failed"],
      ["unavailable", 503, "pds_unreachable"],
    ] as const;
    for (const [reason, status, code] of cases) {
      const app = internalApi(
        testDeps({
          libraryImages: { read: async () => ({ ok: false, reason }) },
          sessions: { current: async () => null },
        }),
      );
      const response = await read(app);
      const body = ((await problemOf(response)) as { code: string }).code;
      expect({ reason, status: response.status, body }).toEqual({
        reason,
        status,
        body: code,
      });
    }
  });

  test("an_address_that_is_not_a_did_rkey_and_cid_is_refused_before_any_read", async () => {
    const app = internalApi(testDeps());
    for (const path of [
      `/users/alice.example.com/images/${RKEY}/${VERSION}`,
      `/users/${DID}/images/a%2Fb/${VERSION}`,
      `/users/${DID}/images/${RKEY}/QmNotBase32`,
    ]) {
      expect({ path, status: (await read(app, path)).status }).toEqual({
        path,
        status: 422,
      });
    }
  });

  test("a_picture_outside_the_repo_is_shown_only_through_a_card_the_caller_is_shown_that_names_it", async () => {
    const OTHER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
    const card = (cid: string) =>
      ({
        type: "image",
        image: {
          image: { uri: `at://${DID}/sh.unset.embed.image/${RKEY}`, cid },
          alt: "",
        },
      }) as never;
    const asked: string[] = [];
    const base = testDeps();
    const app = ({
      viewer,
      decision = "allow",
      blocked = false,
      privateCards = [card(VERSION)],
      followerCards = null,
    }: {
      viewer: string | null;
      decision?: "allow" | "deny";
      blocked?: boolean | null;
      privateCards?: never[];
      followerCards?: never[] | null;
    }) =>
      internalApi(
        testDeps({
          graph: {
            ...base.graph,
            safety: async () =>
              blocked === null
                ? { ok: false, failure: "pds_unreachable" }
                : { ok: true, value: { blocked, muted: false } },
            side: async (_viewer, _owner, kind) => ({
              ok: true,
              value: kind === "follow" && followerCards !== null ? "accepted" : "none",
            }),
          },
          libraryImages: {
            read: async () => ({ ok: false, reason: "not_found" }),
          },
          privateImages: {
            read: async (did) => {
              asked.push(did);
              return { ok: true, bytes: FILE };
            },
          },
          publicProfiles: {
            read: async () => ({
              ok: true,
              profile: { did: DID, handle: "owner.test" },
              cards: [],
              visibility: "public",
              style: DEFAULT_STYLE,
            }),
          },
          privatePages: {
            read: async () => ({ ok: true, cards: privateCards }),
          },
          audiencePages: {
            read: async (_viewer, _owner, audience) =>
              audience === "followers" && followerCards !== null
                ? { ok: true, cards: followerCards }
                : { ok: false, reason: "forbidden" },
          },
          sessions: {
            current: async () => (viewer === null ? null : { did: viewer, expiresAt: new Date() }) as never,
          },
          authorizer: { may: async () => decision },
        }),
      );
    expect((await read(app({ viewer: null }))).status).toBe(404);
    expect((await read(app({ viewer: OTHER, decision: "deny" }))).status).toBe(404);
    expect((await read(app({ viewer: OTHER, privateCards: [card("bafyother")] }))).status).toBe(404);
    expect((await read(app({ viewer: OTHER, blocked: true }))).status).toBe(404);
    expect((await read(app({ viewer: OTHER, blocked: null }))).status).toBe(404);
    expect(asked).toEqual([]);
    const member = await read(app({ viewer: OTHER }));
    expect(new Uint8Array(await member.arrayBuffer())).toEqual(FILE);
    expect(
      (
        await read(
          app({
            viewer: OTHER,
            decision: "deny",
            followerCards: [card(VERSION)],
          }),
        )
      ).status,
    ).toBe(200);
    expect((await read(app({ viewer: DID, decision: "deny", privateCards: [] }))).status).toBe(200);
    expect(asked).toEqual([DID, DID, DID]);
  });

  test("an_avatar_is_read_by_owner_did_and_blob_cid", async () => {
    const asked: (string | undefined)[][] = [];
    const app = internalApi(
      testDeps({
        libraryImages: {
          readAvatar: async (did, cid) => {
            asked.push([did, cid]);
            return { ok: true, bytes: FILE };
          },
        },
      }),
    );
    const response = await read(app, `/users/${DID}/avatar?cid=${VERSION}`);
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(FILE);
    expect((await read(app, `/users/${DID}/avatar`)).status).toBe(200);
    expect(asked).toEqual([
      [DID, VERSION],
      [DID, undefined],
    ]);
    expect((await read(app, `/users/alice.example.com/avatar`)).status).toBe(422);
  });

  test("an_account_unset_does_not_know_is_not_found_and_nothing_is_fetched", async () => {
    const fetched: string[] = [];
    const app = (known: () => Promise<boolean>) =>
      internalApi(
        testDeps({
          members: { has: async () => false, known },
          sessions: { current: async () => null },
          libraryImages: {
            read: async (did) => {
              fetched.push(did);
              return { ok: true, bytes: FILE };
            },
            readAvatar: async (did) => {
              fetched.push(did);
              return { ok: true, bytes: FILE };
            },
          },
        }),
      );
    for (const path of [`/users/${DID}/images/${RKEY}/${VERSION}`, `/users/${DID}/avatar`]) {
      const unknown = await read(
        app(async () => false),
        path,
      );
      expect(unknown.status).toBe(404);
      expect(await unknown.json()).toMatchObject({ code: "not_found" });
      const down = await read(
        app(() => Promise.reject(new Error("down"))),
        path,
      );
      expect(down.status).toBe(503);
      expect(await down.json()).toMatchObject({ code: "pds_unreachable" });
    }
    expect(fetched).toEqual([]);
  });

  test("a_did_unset_does_not_know_has_its_avatar_asked_of_the_group_host_as_a_community", async () => {
    const asked: unknown[][] = [];
    const app = internalApi(
      testDeps({
        members: { has: async () => false, known: async () => false },
        sessions: { current: async () => null },
        communityAvatars: async (...args) => {
          asked.push(args);
          return { ok: true, bytes: FILE };
        },
      }),
    );
    const shown = await read(app, `/users/${DID}/avatar?cid=${VERSION}`);
    expect(shown.status).toBe(200);
    expect(new Uint8Array(await shown.arrayBuffer())).toEqual(FILE);
    expect(asked).toEqual([[DID, VERSION]]);
  });

  test("a_did_unset_does_not_know_is_asked_of_the_group_host_as_a_community_with_the_viewer", async () => {
    const VIEWER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
    const asked: unknown[][] = [];
    const app = (viewer: string | null) =>
      internalApi(
        testDeps({
          members: { has: async () => false, known: async () => false },
          sessions: { current: async () => (viewer === null ? null : { did: viewer as Did, expiresAt: new Date() }) },
          communityImages: async (...args) => {
            asked.push(args);
            return args[3] === undefined ? { ok: false, reason: "not_found" } : { ok: true, bytes: FILE };
          },
        }),
      );
    const visitor = await read(app(null));
    expect(visitor.status).toBe(404);
    const member = await read(app(VIEWER));
    expect(member.status).toBe(200);
    expect(new Uint8Array(await member.arrayBuffer())).toEqual(FILE);
    expect(asked).toEqual([
      [DID, RKEY, VERSION, undefined],
      [DID, RKEY, VERSION, VIEWER],
    ]);
  });
});

describe("people search", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  const signedIn = {
    current: async () => ({ did: ME, expiresAt: new Date() }),
  };
  const visitor = { current: async () => null };
  const find = (app: ReturnType<typeof internalApi>, query = "") =>
    app.handle(new Request(`http://backend/search/people${query}`));
  const ADA = {
    did: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb",
    handle: "ada.test",
    displayName: "Ada",
  };
  const BEA = {
    did: "did:plc:cccccccccccccccccccccccc",
    handle: "bea.test",
    displayName: "Bea",
  };
  const hiding = (blocked: string[] = [], muted: string[] = [], blockedMe: string[] = [], unreadable: string[] = []) =>
    ({
      hidden: async () => ({
        ok: true,
        value: { blocked: new Set(blocked), muted: new Set(muted) },
      }),
      safety: async (owner: string, viewer: string) => {
        expect(viewer).toBe(ME);
        if (unreadable.includes(owner)) return { ok: false, failure: "pds_unreachable" };
        return { ok: true, value: { blocked: blockedMe.includes(owner), muted: false } };
      },
    }) as never;

  test("a member gets the people the query finds, and the latest edits without one", async () => {
    const asked: (string | null)[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        graph: hiding(),
        searchPeople: async (words) => {
          asked.push(words);
          return { people: [ADA], more: false };
        },
      }),
    );
    const response = await find(app, "?q=ada");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: [ADA] });
    expect((await find(app)).status).toBe(200);
    expect(asked).toEqual(["ada", null]);
  });

  test("the order is the latest edits unless joined is asked for, and nothing else is taken", async () => {
    const orders: string[] = [];
    const app = internalApi(
      testDeps({
        sessions: visitor,
        searchPeople: async (_, __, ___, order) => {
          orders.push(order);
          return { people: [ADA], more: false };
        },
      }),
    );
    expect((await find(app)).status).toBe(200);
    expect((await find(app, "?order=joined")).status).toBe(200);
    expect((await find(app, "?order=updated&q=ada")).status).toBe(200);
    expect((await find(app, "?order=popular")).status).toBe(422);
    expect(orders).toEqual(["updated", "joined", "updated"]);
  });

  test("a visitor without a session browses everyone, and no blocks are read", async () => {
    let read = 0;
    const app = internalApi(
      testDeps({
        sessions: visitor,
        graph: {
          hidden: async () => {
            read += 1;
            return { ok: false, failure: "pds_unreachable" };
          },
        } as never,
        searchPeople: async (_, excluded) => ({
          people: excluded.length === 0 ? [ADA, BEA] : [],
          more: false,
        }),
      }),
    );
    const response = await find(app, "?q=a");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: [ADA, BEA] });
    expect(read).toBe(0);
  });

  test("pages follow the cursor, which names the next page only while there is one", async () => {
    const pages: number[] = [];
    const app = internalApi(
      testDeps({
        sessions: visitor,
        searchPeople: async (_, __, page) => {
          pages.push(page);
          return { people: [page === 1 ? ADA : BEA], more: page === 1 };
        },
      }),
    );
    expect(await (await find(app)).json()).toEqual({
      data: [ADA],
      cursor: "2",
    });
    expect(await (await find(app, "?cursor=2")).json()).toEqual({
      data: [BEA],
    });
    expect(pages).toEqual([1, 2]);
    for (const cursor of ["0", "x", "100", "-1"]) expect((await find(app, `?cursor=${cursor}`)).status).toBe(422);
    expect(await (await find(app, "?cursor=51")).json()).toEqual({ data: [] });
    expect(pages).toEqual([1, 2]);
  });

  test("an index that cannot answer is 503 search_unavailable", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        graph: hiding(),
        searchPeople: async () => {
          throw new Error("down");
        },
      }),
    );
    const response = await find(app, "?q=ada");
    expect(response.status).toBe(503);
    expect(((await problemOf(response)) as { code: string }).code).toBe("search_unavailable");
  });

  test("people the member blocked or muted are left out, and unreadable blocks show no one", async () => {
    const found = (graph: never) =>
      find(
        internalApi(
          testDeps({
            sessions: signedIn,
            graph,
            searchPeople: async (_, excluded) => ({
              people: [ADA, BEA].filter((person) => !excluded.includes(person.did)),
              more: false,
            }),
          }),
        ),
        "?q=a",
      );
    expect(await (await found(hiding([ADA.did]))).json()).toEqual({
      data: [BEA],
    });
    expect(await (await found(hiding([], [BEA.did]))).json()).toEqual({
      data: [ADA],
    });
    const down = await found({
      hidden: async () => ({ ok: false, failure: "pds_unreachable" }),
    } as never);
    expect(down.status).toBe(503);
  });

  test("people who blocked the member, or whose blocks cannot be read, are left out of the page", async () => {
    const found = (graph: never) =>
      find(
        internalApi(
          testDeps({
            sessions: signedIn,
            graph,
            searchPeople: async () => ({ people: [ADA, BEA], more: true }),
          }),
        ),
        "?q=a",
      );
    expect(await (await found(hiding([], [], [ADA.did]))).json()).toEqual({ data: [BEA], cursor: "2" });
    expect(await (await found(hiding([], [], [], [BEA.did]))).json()).toEqual({ data: [ADA], cursor: "2" });
    expect(await (await found(hiding())).json()).toEqual({ data: [ADA, BEA], cursor: "2" });
  });
});

const SEARCH_CAPS = {
  categories: ["web", "images", "videos", "news"] as const,
  media: false,
  languages: ["en", "fr"],
  freshness: ["anytime", "day", "week", "month", "year"] as const,
  safeSearch: [0, 1, 2] as const,
  defaultSafeSearch: 1 as const,
  engines: [
    {
      name: "image default",
      defaultEnabled: true,
      available: true,
      paging: true,
      categories: ["images"] as const,
      languages: [],
      language: false,
      freshness: false,
      safeSearch: true,
    },
    {
      name: "brave",
      defaultEnabled: true,
      available: true,
      paging: true,
      categories: ["web", "news"] as const,
      languages: ["en", "fr"],
      language: true,
      freshness: true,
      safeSearch: true,
    },
  ],
};

describe("web search", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  const signedIn = {
    current: async () => ({ did: ME, expiresAt: new Date() }),
  };
  const search = (app: ReturnType<typeof internalApi>, q: string) =>
    app.handle(new Request(`http://backend/search/web?${new URLSearchParams({ q }).toString()}`));
  const RESULT = {
    title: "Bun",
    url: "https://bun.sh/",
    snippet: "A runtime",
    engines: ["brave"],
  };

  test("a member gets the provider's results for the query", async () => {
    const asked: string[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        searchCapabilities: async () => SEARCH_CAPS,
        searchWeb: async (query) => {
          asked.push(query);
          return { ok: true, results: [RESULT], partial: false };
        },
      }),
    );
    const response = await search(app, "bun runtime");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: [RESULT], partial: false });
    expect(asked).toEqual(["bun runtime"]);
  });

  test("pictures get proxy links when the proxy is set up, and the originals stay destinations", async () => {
    const pictured = {
      ...RESULT,
      thumbnailUrl: "https://i.example/t.jpg",
      imageUrl: "https://i.example/i.jpg",
    };
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        searchCapabilities: async () => SEARCH_CAPS,
        searchWeb: async () => ({
          ok: true,
          results: [pictured, RESULT],
          partial: false,
        }),
        pictureLink: (source, size) => (source.endsWith("t.jpg") ? `/_picture/${size}` : null),
      }),
    );
    const response = await search(app, "bun");
    expect(await response.json()).toEqual({
      data: [{ ...pictured, thumbnailPicture: "/_picture/thumb" }, RESULT],
      partial: false,
    });
  });

  test("without a session it is 401 and the provider is never asked", async () => {
    const app = internalApi(testDeps({ sessions: { current: async () => null } }));
    const response = await search(app, "x");
    expect(response.status).toBe(401);
    expect(((await problemOf(response)) as { code: string }).code).toBe("no_session");
  });

  test("an empty or too long query is 422 before the session is read", async () => {
    const app = internalApi(testDeps());
    expect((await search(app, "")).status).toBe(422);
    expect((await search(app, "q".repeat(257))).status).toBe(422);
  });

  test("a provider that cannot answer is 503 search_unavailable", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        searchCapabilities: async () => SEARCH_CAPS,
        searchWeb: async () => ({ ok: false, reason: "unavailable" }),
      }),
    );
    const response = await search(app, "x");
    expect(response.status).toBe(503);
    expect(((await problemOf(response)) as { code: string }).code).toBe("search_unavailable");
  });
  test("forwards a validated page and exposes partial success", async () => {
    const asked: unknown[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        searchCapabilities: async () => SEARCH_CAPS,
        searchWeb: async (query, page, category) => {
          asked.push([query, page, category]);
          return { ok: true, results: [RESULT], partial: true };
        },
      }),
    );
    const response = await app.handle(new Request("http://backend/search/web?q=garden&page=3&category=images"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: [RESULT], partial: true });
    expect(asked).toEqual([["garden", 3, "images"]]);
    expect((await app.handle(new Request("http://backend/search/web?q=x&category=music"))).status).toBe(422);
    for (const page of ["0", "-1", "1.5", "101", "abc"]) {
      expect((await app.handle(new Request(`http://backend/search/web?q=garden&page=${page}`))).status).toBe(422);
    }
    expect(asked).toHaveLength(1);
  });
});

describe("search capabilities and media", () => {
  const signedIn = {
    current: async () => ({
      did: parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did,
      expiresAt: new Date(),
    }),
  };
  test("both endpoints require a session before invoking providers", async () => {
    let calls = 0;
    const app = internalApi(
      testDeps({
        sessions: { current: async () => null },
        searchCapabilities: async () => {
          calls++;
          return SEARCH_CAPS;
        },
        searchMedia: async () => {
          calls++;
          return { ok: false, reason: "unavailable" };
        },
      }),
    );
    for (const path of [
      "/search/capabilities",
      "/search/media?path=" + encodeURIComponent("/image?url=https://example.com/a&h=" + "a".repeat(64)),
    ])
      expect((await app.handle(new Request("http://backend" + path))).status).toBe(401);
    expect(calls).toBe(0);
  });
  test("returns enabled categories and explicitly disabled media", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        searchCapabilities: async () => ({
          ...SEARCH_CAPS,
          categories: ["web", "images"],
          media: false,
        }),
      }),
    );
    expect(await (await app.handle(new Request("http://backend/search/capabilities"))).json()).toEqual({
      ...SEARCH_CAPS,
      categories: ["web", "images"],
      media: false,
    });
  });
  test("relays authenticated bytes privately and maps provider refusal", async () => {
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const path = "/image?url=https://example.com/a&h=" + "a".repeat(64);
    for (const ok of [true, false]) {
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          searchCapabilities: async () => SEARCH_CAPS,
          searchMedia: async (asked) => {
            expect(asked).toBe(path);
            return ok ? { ok: true, bytes, contentType: "image/png" } : { ok: false, reason: "unavailable" };
          },
        }),
      );
      const response = await app.handle(
        new Request("http://backend/search/media?" + new URLSearchParams({ path }).toString()),
      );
      expect(response.status).toBe(ok ? 200 : 503);
      if (ok) {
        expect(response.headers.get("x-image-content-type")).toBe("image/png");
        expect(response.headers.get("cache-control")).toBe("private, no-store");
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
      }
    }
  });
});

describe("sending an email code", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  const signedIn = {
    current: async () => ({ did: ME, expiresAt: new Date() }),
  };

  test("a sent code answers 204 with no body, for a new address and for the proven one", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: { may: async () => "allow" },
        confirmations: {
          startEmail: async () => "sent",
          sendCode: async () => "sent",
        },
      }),
    );
    for (const [path, body] of [
      ["/me/security-email-registrations", { email: "a@example.com" }],
      ["/me/confirmation-codes", undefined],
    ] as const) {
      const response = await app.handle(
        new Request(`http://backend${path}`, {
          method: "POST",
          ...requestBody(body),
        }),
      );
      expect([path, response.status, await response.text()]).toEqual([path, 204, ""]);
    }
  });
});

describe("deleting a picture", () => {
  const ME = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
  const FILE = "bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy";
  const remove = (app: ReturnType<typeof internalApi>) =>
    app.handle(new Request(`http://backend/me/pictures/${FILE}`, { method: "DELETE" }));

  test("the avatar's picture takes the avatar back to the generated one first, and a failed reset deletes nothing", async () => {
    const steps: string[] = [];
    const app = (avatar: string | undefined, reset: "ok" | "pds_unreachable") =>
      internalApi(
        testDeps({
          sessions: {
            current: async () => ({ did: ME, expiresAt: new Date() }) as never,
          },
          authorizer: { may: async () => "allow" },
          profiles: {
            get: async () => ({
              ok: true,
              profile: { did: ME, ...(avatar === undefined ? {} : { avatar }) },
            }),
            edit: async (_did, edit) => {
              steps.push(`edit ${JSON.stringify(edit)}`);
              return reset === "ok" ? { ok: true, profile: { did: ME } } : { ok: false, reason: reset };
            },
          },
          cards: {
            listRecords: async (_did, collection) => {
              if (collection === "sh.unset.embed.image") steps.push("delete");
              return { ok: true, records: [] };
            },
          },
          privateCards: {
            listRecords: async () => ({ ok: true, records: [] }),
          },
        }),
      );
    expect((await remove(app(FILE, "ok"))).status).toBe(404);
    expect(steps).toEqual(['edit {"avatar":null}', "delete"]);
    steps.length = 0;
    expect((await remove(app("bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku", "ok"))).status).toBe(404);
    expect(steps).toEqual(["delete"]);
    steps.length = 0;
    expect((await remove(app(FILE, "pds_unreachable"))).status).toBe(503);
    expect(steps).toEqual(['edit {"avatar":null}']);
  });
});

describe("search filter validation", () => {
  const signedIn = {
    current: async () => ({
      did: parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did,
      expiresAt: new Date(),
    }),
  };
  test("explicit zero and all filters reach provider; unsupported values never do", async () => {
    const asked: unknown[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        searchCapabilities: async () => SEARCH_CAPS,
        searchWeb: async (...args) => {
          asked.push(args);
          return { ok: true, results: [], partial: true };
        },
      }),
    );
    const response = await app.handle(
      new Request("http://backend/search/web?q=garden&category=news&page=3&language=fr&freshness=month&safeSearch=0"),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: [], partial: true });
    expect(asked).toEqual([["garden", 3, "news", { language: "fr", freshness: "month", safeSearch: 0 }]]);
    for (const query of [
      "safeSearch=3",
      "safeSearch=-1",
      "safeSearch=0.5",
      "safeSearch=off",
      "freshness=fortnight",
      "language=zz",
      "category=images&freshness=day",
      "category=music",
    ])
      expect((await app.handle(new Request("http://backend/search/web?q=garden&" + query))).status).toBe(422);
    expect(asked).toHaveLength(1);
    expect((await app.handle(new Request("http://backend/search/web?q=garden"))).status).toBe(200);
    expect(asked[1]).toEqual(["garden", 1, "web", {}]);
  });
  test("advertises and accepts the native weekly range", async () => {
    const asked: unknown[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        searchCapabilities: async () => SEARCH_CAPS,
        searchWeb: async (...args) => {
          asked.push(args);
          return { ok: true, results: [], partial: false };
        },
      }),
    );
    const capabilities = await app.handle(new Request("http://backend/search/capabilities"));
    expect(capabilities.status).toBe(200);
    expect(await capabilities.json()).toMatchObject({
      freshness: ["anytime", "day", "week", "month", "year"],
    });
    const found = await app.handle(new Request("http://backend/search/web?q=garden&freshness=week"));
    expect(found.status).toBe(200);
    expect(asked).toEqual([["garden", 1, "web", { freshness: "week" }]]);
    expect(
      (await app.handle(new Request("http://backend/search/web?q=garden&category=images&freshness=week"))).status,
    ).toBe(422);
    expect(asked).toHaveLength(1);
  });
  test("source selections require advertised category membership and selected date support", async () => {
    const asked: unknown[] = [];
    const capabilities = {
      ...SEARCH_CAPS,
      engines: [
        ...SEARCH_CAPS.engines,
        {
          name: "encyclopedia",
          defaultEnabled: true,
          available: true,
          paging: true,
          categories: ["web"] as const,
          languages: [],
          language: false,
          freshness: false,
          safeSearch: false,
        },
        {
          name: "image source",
          defaultEnabled: true,
          available: true,
          paging: true,
          categories: ["images"] as const,
          languages: [],
          language: false,
          freshness: false,
          safeSearch: false,
        },
      ],
    };
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        searchCapabilities: async () => capabilities,
        searchWeb: async (...args) => {
          asked.push(args);
          return { ok: true, results: [], partial: false };
        },
      }),
    );
    const request = (engines: string, extra = "") =>
      app.handle(new Request(`http://backend/search/web?q=garden&engines=${encodeURIComponent(engines)}${extra}`));
    expect((await request("brave,encyclopedia", "&freshness=week")).status).toBe(200);
    expect(asked).toEqual([["garden", 1, "web", { freshness: "week", engines: ["brave", "encyclopedia"] }]]);
    expect((await request("encyclopedia")).status).toBe(200);
    expect((await request("image source", "&category=images")).status).toBe(200);
    for (const engines of [
      "",
      "unknown",
      "image source",
      "brave,brave",
      "brave,",
      " brave",
      "brave\n",
      "b".repeat(101),
    ])
      expect((await request(engines)).status).toBe(422);
    expect((await request("encyclopedia", "&freshness=week")).status).toBe(422);
    expect(asked).toHaveLength(3);
  });
  test("catalog opt-ins are selectable while non-online sources and empty native defaults are refused", async () => {
    const asked: unknown[] = [];
    const base = {
      languages: [],
      language: false,
      freshness: false,
      safeSearch: false,
      paging: false,
    };
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        searchCapabilities: async () => ({
          ...SEARCH_CAPS,
          categories: ["web", "map"],
          engines: [
            {
              ...base,
              name: "web default",
              categories: ["web"],
              defaultEnabled: true,
              available: true,
            },
            {
              ...base,
              name: "calculator",
              categories: ["web"],
              defaultEnabled: true,
              available: false,
            },
            {
              ...base,
              name: "map opt-in",
              categories: ["map"],
              defaultEnabled: false,
              available: true,
            },
          ],
        }),
        searchWeb: async (...args) => {
          asked.push(args);
          return { ok: true, results: [], partial: false };
        },
      }),
    );
    const request = (params: string) => app.handle(new Request(`http://backend/search/web?q=garden&${params}`));
    expect((await request("category=web")).status).toBe(200);
    expect(asked).toEqual([["garden", 1, "web", { engines: ["web default"] }]]);
    expect((await request("category=web&engines=calculator")).status).toBe(422);
    expect((await request("category=map")).status).toBe(422);
    expect((await request("category=map&engines=map%20opt-in")).status).toBe(200);
    expect(asked[1]).toEqual(["garden", 1, "map", { engines: ["map opt-in"] }]);
  });
  test("unavailable capabilities fail recoverably before search", async () => {
    let calls = 0;
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        searchCapabilities: async () => ({ ...SEARCH_CAPS, categories: [] }),
        searchWeb: async () => {
          calls++;
          return { ok: true, results: [], partial: false };
        },
      }),
    );
    expect((await app.handle(new Request("http://backend/search/web?q=garden&safeSearch=2"))).status).toBe(503);
    expect(calls).toBe(0);
  });
});
