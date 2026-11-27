// A ceremony that is not a cookie value never reaches Better Auth's Cookie header.
import { describe, expect, test } from "bun:test";
import type { Auth } from "./better-auth.ts";
import { createPasskeys } from "./passkeys.ts";

describe("finishRegistration", () => {
  test("a metacharacter is refused before the cookie is set", async () => {
    let forwarded: boolean;
    const auth = {
      api: {
        verifyPasskeyRegistration: () => {
          forwarded = true;
          throw new Error("forwarded");
        },
      },
      $context: Promise.resolve({ createAuthCookie: () => ({ name: "better-auth-passkey" }) }),
    } as unknown as Auth;
    const passkeys = createPasskeys(auth);
    for (const ceremony of ["a;b", "a\nb", "a b", "a,b"]) {
      forwarded = false;
      const result = await passkeys.finishRegistration(new Headers(), { ceremony, response: {} });
      expect(result).toEqual({ ok: false, reason: "refused" });
      expect(forwarded).toBe(false);
    }
  });
});
