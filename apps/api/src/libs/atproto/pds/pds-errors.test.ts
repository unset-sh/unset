// The pure classifiers.

import { describe, expect, test } from "bun:test";
import {
  AuthMethodUnsatisfiableError,
  OAuthResponseError,
  TokenInvalidError,
  TokenRefreshError,
} from "@atproto/oauth-client";
import { NetGuardError } from "../../egress/index.ts";
import { isDpopNonceHandshake, restoreOutcome } from "./pds-errors.ts";

const http = (status: number, error?: string, headers?: Headers | Record<string, string>) =>
  Object.assign(new Error("http"), { status, ...(error === undefined ? {} : { error }), headers });

describe("isDpopNonceHandshake", () => {
  test("isDpopNonceHandshake.cases", () => {
    expect(isDpopNonceHandshake({ error: "use_dpop_nonce" })).toBe(true);
    expect(isDpopNonceHandshake(http(401, "use_dpop_nonce"))).toBe(true);
    const headers = new Headers();
    headers.set("www-authenticate", 'DPoP error="use_dpop_nonce"');
    expect(isDpopNonceHandshake(http(401, undefined, headers))).toBe(true);
    expect(isDpopNonceHandshake(http(401, undefined, { "WWW-Authenticate": 'error="use_dpop_nonce"' }))).toBe(true);
    expect(isDpopNonceHandshake(http(401, "InvalidToken"))).toBe(false);
  });
});

describe("restoreOutcome", () => {
  test("restore_classes", () => {
    const did = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
    expect(restoreOutcome(new TokenRefreshError(did, "The session was revoked"))).toBe("auth_dead");
    expect(restoreOutcome(new TokenInvalidError(did))).toBe("auth_dead");
    expect(restoreOutcome(new AuthMethodUnsatisfiableError("gone"))).toBe("auth_dead");
    const lock = new Error("lock");
    lock.name = "LockError";
    Object.assign(lock, { code: "lock.timeout" });
    expect(restoreOutcome(lock)).toBe("lock_timeout");
    expect(restoreOutcome(new NetGuardError("egress.connect"))).toBe("unavailable");
    expect(restoreOutcome(new OAuthResponseError(new Response(null, { status: 503 }), {}))).toBe("unavailable");
    expect(restoreOutcome(new TypeError("something else"))).toBe("unexpected");
    // As the OAuth library passes on what its fetch threw, a refusal and an outage alike.
    const wrapped = (code: "egress.dns_failed" | "egress.private_address") =>
      new Error("resolving failed", { cause: new Error("fetch failed", { cause: new NetGuardError(code) }) });
    expect(restoreOutcome(wrapped("egress.dns_failed"))).toBe("unavailable");
    expect(restoreOutcome(wrapped("egress.private_address"))).toBe("unexpected");
  });
});
