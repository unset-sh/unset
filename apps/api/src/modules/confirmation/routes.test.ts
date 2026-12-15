// The confirmation routes through the internal API: each outcome's status and code, and the label the app gets.
import { describe, expect, test } from "bun:test";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import { internalApi } from "../../server/http/internal-api.ts";
import { testDeps } from "../../server/http/test-deps/index.ts";
import type { ConfirmationsPort } from "./contracts.ts";

const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const signedIn = { current: async () => ({ did: ME, expiresAt: new Date() }) };

const call = (confirmations: Partial<ConfirmationsPort>, method: string, path: string, body?: unknown) =>
  internalApi(
    testDeps({
      sessions: signedIn,
      confirmations,
      authorizer: { may: async () => "allow" as const },
      profiles: { get: async () => ({ ok: true, profile: { did: ME, handle: "alice.test" } }) as never },
    }),
  ).handle(
    new Request(`http://backend${path}`, {
      method,
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    }),
  );
const codeOf = async (response: Response) => ((await response.json()) as { code?: string }).code;

describe("POST /me/confirmations", () => {
  test("a right code is 204; each refusal has its status", async () => {
    const cases = [
      ["ok", 204],
      ["code_refused", 400],
      ["code_expired", 400],
      ["locked", 429],
      ["method_missing", 403],
      ["no_session", 401],
    ] as const;
    for (const [outcome, status] of cases) {
      const response = await call({ confirm: async () => outcome }, "POST", "/me/confirmations", {
        method: "backup",
        code: "abcde-12345",
      });
      expect({ outcome, status: response.status }).toEqual({ outcome, status });
      if (outcome !== "ok") expect(await codeOf(response)).toBe(outcome);
    }
  });

  test("a code in neither form is 422 and reaches nothing", async () => {
    const response = await call({}, "POST", "/me/confirmations", { method: "email", code: "12 34 56" });
    expect(response.status).toBe(422);
  });
});

describe("methods", () => {
  test("the app is labelled with the member's handle", async () => {
    let label = "";
    const response = await call(
      {
        startAuthenticator: async (_headers, given) => {
          label = given;
          return { ok: true, uri: "otpauth://totp/Unset:x?secret=S", backupCodes: ["aaaaa-bbbbb"] };
        },
      },
      "POST",
      "/me/authenticator-registrations",
    );
    expect(response.status).toBe(201);
    expect(label).toBe("alice.test");
  });

  test("a change without a fresh confirmation is 403 passkey_required", async () => {
    const response = await call({ removeEmail: async () => "passkey_required" }, "DELETE", "/me/security-email");
    expect(response.status).toBe(403);
    expect(await codeOf(response)).toBe("passkey_required");
  });

  test("no mail server is 503 mail_unavailable; an address with a space is 422", async () => {
    const response = await call(
      { startEmail: async () => "mail_unavailable" },
      "POST",
      "/me/security-email-registrations",
      {
        email: "me@example.com",
      },
    );
    expect(response.status).toBe(503);
    expect(await codeOf(response)).toBe("mail_unavailable");
    const bad = await call({}, "POST", "/me/security-email-registrations", { email: "me @example.com" });
    expect(bad.status).toBe(422);
  });
});
