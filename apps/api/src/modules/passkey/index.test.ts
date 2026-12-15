import { describe, expect, test } from "bun:test";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import { WEBAUTHN_JSON_BYTES } from "./model.ts";
import { internalApi } from "../../server/http/internal-api.ts";
import { MAX_REQUEST_BODY_BYTES } from "../../server/http/serve.ts";
import { testDeps } from "../../server/http/test-deps/index.ts";
import { problemOf, post } from "../../server/http/test-deps/requests.ts";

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
