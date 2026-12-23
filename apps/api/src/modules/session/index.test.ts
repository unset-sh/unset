import { describe, expect, test } from "bun:test";
import type { EmailCheck } from "../../shared/identity/email.ts";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import { createLogger } from "../../shared/log/index.ts";
import { internalApi } from "../../app.ts";
import { createServer } from "../../serve.ts";
import { testDeps } from "../../app-tests/test-deps/index.ts";
import type { OAuthClientMetadata } from "./contracts.ts";
import { get, problemOf } from "../../app-tests/test-deps/requests.ts";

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
      alsoKnownAs: ["at://unset.test"],
      verificationMethod: [
        {
          id: "did:web:unset.test#atproto",
          type: "Multikey" as const,
          controller: "did:web:unset.test",
          publicKeyMultibase: "zQ3shokFTS3brHcDQrn82RUDfCZESWL1ZdCEJwekUDPQiYBme",
        },
      ],
      service: [
        {
          id: "#atproto_pds" as const,
          type: "AtprotoPersonalDataServer" as const,
          serviceEndpoint: "https://pds.unset.test",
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

  test("a session gone between the reads is no session; one whose grant is gone is still a session", async () => {
    const response = await read(withEmail(null).app);
    expect(response.status).toBe(401);
    expect(((await problemOf(response)) as { code: string }).code).toBe("no_session");
    const disconnected = await read(withEmail({ status: "confirmed", asked: "ended" }).app);
    expect(disconnected.status).toBe(200);
    expect(await disconnected.json()).toMatchObject({ did: ME, email: "confirmed" });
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

  test("a check without a session, or without a grant, is 401, and says which", async () => {
    const codeOf = async (response: Response) => [response.status, ((await response.json()) as { code: string }).code];
    const disconnected = withEmail({ status: "confirmed", asked: "ended" }).app;
    expect(await codeOf(await recheck(disconnected))).toEqual([401, "session_ended"]);
    expect(await codeOf(await recheck(withEmail(null).app))).toEqual([401, "no_session"]);
    const anonymous = internalApi(testDeps({ sessions: { current: async () => null } }));
    expect((await recheck(anonymous)).status).toBe(401);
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
