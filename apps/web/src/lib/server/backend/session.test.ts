import { describe, expect, test, vi } from "vitest";
import { deadline, over, problem, respondWith, TOKEN } from "./accounts-test-fixtures.ts";

const NONCE = `${"A".repeat(42)}Q`;
const LEGAL = { terms: "2026-12-01", privacy: "2026-12-02" };
const EXPIRES_AT = "2026-12-05T00:00:00.000Z";

describe("backend session", () => {
  test("sign_in_server_returns_the_server_or_null_under_the_supplied_deadline", async () => {
    for (const server of ["https://pds.example", null]) {
      const { accounts, seen } = over(200, { server });
      const signal = deadline();
      expect(await accounts.signInServer(TOKEN, signal)).toBe(server);
      expect(seen[0]).toMatchObject({
        url: "http://backend.internal:3000/me/sign-in-server",
        method: "GET",
        body: undefined,
        signal,
      });
      expect(seen[0]?.signal).toBe(signal);
      expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
      expect(seen[0]?.headers.has("cookie")).toBe(false);
    }
  });

  test("sign_in_server_returns_null_for_http_errors_and_failed_fetch", async () => {
    for (const [status, code] of [
      [401, "no_session"],
      [500, "failed"],
      [418, "made_up"],
    ] as const) {
      expect(await over(status, problem(status, code)).accounts.signInServer(TOKEN, deadline())).toBeNull();
    }
    const { accounts } = respondWith(() => {
      throw new TypeError("synthetic backend unavailable");
    });
    expect(await accounts.signInServer(TOKEN, deadline())).toBeNull();
  });

  test("sign_in_server_throws_for_malformed_json_instead_of_returning_null", async () => {
    const { accounts } = respondWith(
      () => new Response("{", { status: 200, headers: { "content-type": "application/json" } }),
    );
    await expect(accounts.signInServer(TOKEN, deadline())).rejects.toThrow("service.unavailable");
  });

  test("accept_legal_sends_only_the_versions_and_accepts_a_bodyless_success", async () => {
    const { accounts, seen } = over(204);
    const signal = deadline();
    expect(await accounts.acceptLegal(TOKEN, LEGAL, signal)).toEqual({ ok: true });
    expect(seen[0]).toMatchObject({ url: "http://backend.internal:3000/me/legal", method: "PUT", signal });
    expect(seen[0]?.body).toEqual(LEGAL);
    expect(seen[0]?.signal).toBe(signal);
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(await over(401, problem(401, "no_session")).accounts.acceptLegal(TOKEN, LEGAL, deadline())).toEqual({
      ok: false,
      code: "login.session_ended",
      sessionEnded: true,
    });
    for (const [status, code] of [
      [500, "failed"],
      [418, "made_up"],
    ] as const) {
      await expect(over(status, problem(status, code)).accounts.acceptLegal(TOKEN, LEGAL, deadline())).rejects.toThrow(
        "service.unavailable",
      );
    }
    const down = respondWith(() => {
      throw new TypeError("synthetic backend unavailable");
    });
    await expect(down.accounts.acceptLegal(TOKEN, LEGAL, deadline())).rejects.toThrow("service.unavailable");
  });

  test("member_of_preserves_null_and_recorded_legal_versions", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-04T00:00:00.000Z"));
    try {
      for (const legal of [null, LEGAL]) {
        const session = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", expiresAt: EXPIRES_AT, email: "confirmed", legal };
        const { accounts, seen } = over(200, session);
        const signal = deadline();
        expect(await accounts.memberOf(TOKEN, signal)).toEqual(session);
        expect(seen[0]).toMatchObject({
          url: "http://backend.internal:3000/me/session",
          method: "GET",
          body: undefined,
          signal,
        });
        expect(seen[0]?.signal).toBe(signal);
        expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
        expect(seen[0]?.headers.has("cookie")).toBe(false);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  test("ending_a_browser's_sign_ins_sends_its_nonce_and_its_session_if_it_has_one", async () => {
    const { accounts, seen } = over(204);
    await accounts.endSignIns(NONCE, deadline(), TOKEN);
    await accounts.endSignIns(NONCE, deadline());
    expect(seen.map(({ url, body }) => [url, body])).toEqual([
      ["http://backend.internal:3000/auth/sign-in/atproto/end", { nonce: NONCE }],
      ["http://backend.internal:3000/auth/sign-in/atproto/end", { nonce: NONCE }],
    ]);
    expect(seen.map(({ headers }) => headers.get("authorization"))).toEqual([`Bearer ${TOKEN}`, null]);
    await expect(over(503).accounts.endSignIns(NONCE, deadline())).rejects.toThrow("service.unavailable");
  });

  test("sign_out_sends_a_bodyless_post_and_a_lost_answer_is_not_called_failed", async () => {
    const { accounts, seen } = over(204);
    const signal = deadline();
    expect(await accounts.signOut(TOKEN, signal)).toBe("ok");
    expect(seen[0]).toMatchObject({
      url: "http://backend.internal:3000/auth/sign-out",
      method: "POST",
      body: undefined,
      signal,
    });
    expect(seen[0]?.signal).toBe(signal);
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    await expect(over(500, problem(500, "failed")).accounts.signOut(TOKEN, deadline())).rejects.toThrow(
      "service.unavailable",
    );
    const down = respondWith(() => {
      throw new TypeError("synthetic backend unavailable");
    });
    await expect(down.accounts.signOut(TOKEN, deadline())).rejects.toThrow("service.unavailable");
    await expect(over(503).accounts.signOut(TOKEN, deadline())).rejects.toThrow("service.unavailable");
  });

  test("start_sign_in_forwards_the_deadline_without_browser_credentials", async () => {
    const url = "https://pds.example/oauth/authorize?request_uri=synthetic";
    const { accounts, seen } = over(200, { url });
    const signal = deadline();
    expect(await accounts.startSignIn("fixture.invalid", NONCE, signal)).toEqual({ ok: true, url });
    expect(seen[0]).toMatchObject({ url: "http://backend.internal:3000/auth/sign-in/atproto", method: "POST", signal });
    expect(seen[0]?.body).toEqual({ handle: "fixture.invalid", nonce: NONCE });
    expect(seen[0]?.signal).toBe(signal);
    expect(seen[0]?.headers.has("authorization")).toBe(false);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
  });

  const NO_BROWSER = { userAgent: null, address: null, held: null };

  test("callback_preserves_the_supplied_user_agent_and_address_or_omits_them_when_null", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-04T00:00:00.000Z"));
    try {
      for (const [userAgent, address, held] of [
        ["Synthetic browser/1.0", "192.0.2.7", TOKEN],
        [null, null, null],
        [null, null, "not a token"],
      ] as const) {
        const { accounts, seen } = over(200, { sessionToken: TOKEN, expiresAt: EXPIRES_AT });
        const signal = deadline();
        expect(
          await accounts.completeSignIn("code=c&state=s&iss=x", NONCE, { userAgent, address, held }, signal),
        ).toEqual({
          ok: true,
          token: TOKEN,
          expiresAt: EXPIRES_AT,
        });
        expect(seen[0]).toMatchObject({
          url: "http://backend.internal:3000/auth/sign-in/atproto/callback",
          method: "POST",
          signal,
        });
        expect(seen[0]?.body).toEqual({
          query: "code=c&state=s&iss=x",
          nonce: NONCE,
          ...(address === null ? {} : { address }),
        });
        expect(seen[0]?.headers.get("user-agent")).toBe(userAgent);
        expect(seen[0]?.signal).toBe(signal);
        // The session this browser already has, and nothing a header could not carry.
        expect(seen[0]?.headers.get("authorization")).toBe(held === TOKEN ? `Bearer ${TOKEN}` : null);
        expect(seen[0]?.headers.has("cookie")).toBe(false);
      }
    } finally {
      vi.useRealTimers();
    }
    expect(
      await over(400, problem(400, "invalid_request")).accounts.completeSignIn("code=c", NONCE, NO_BROWSER, deadline()),
    ).toEqual({ ok: false, code: "login.expired" });
  });
});
