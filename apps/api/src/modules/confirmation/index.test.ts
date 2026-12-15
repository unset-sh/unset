import { describe, expect, test } from "bun:test";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import { internalApi } from "../../server/http/internal-api.ts";
import { testDeps } from "../../server/http/test-deps/index.ts";
import { requestBody } from "../../server/http/test-deps/requests.ts";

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
