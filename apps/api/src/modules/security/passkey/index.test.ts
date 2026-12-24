import { describe, expect, test } from "bun:test";
import { type Did, parseDid } from "../../../shared/identity/index.ts";
import { WEBAUTHN_JSON_BYTES } from "./model.ts";
import { internalApi } from "../../../app.ts";
import { MAX_REQUEST_BODY_BYTES } from "@unset-sh/server-kit";
import { testDeps } from "../../../app-tests/test-deps/index.ts";
import { problemOf, post } from "../../../app-tests/test-deps/requests.ts";

describe("the caller's passkeys", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  const signedIn = {
    current: async () => ({ did: ME, expiresAt: new Date() }),
  };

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
