import { describe, expect, test } from "vitest";
import type { Accounts } from "../accounts/index.ts";
import { TOKEN, deadline, over, problem, respondWith } from "./accounts-test-fixtures.ts";

const STATE = "s".repeat(43);
const PASSKEY = "AAAAAAAAAAAAAAAAAAAAAA";

describe("backend chat characterization", () => {
  test("chatTicket sends step-up and only the selected reset flag", async () => {
    const choices: Parameters<Accounts["chatTicket"]>[2][] = [
      { stepUp: false },
      { stepUp: true, reset: true },
      { stepUp: true, forceReset: true },
    ];
    for (const flags of choices) {
      const { accounts, seen } = over(201, { ticket: "synthetic-ticket" });
      const signal = deadline();
      expect(await accounts.chatTicket(TOKEN, STATE, flags, signal)).toEqual({ ok: true, ticket: "synthetic-ticket" });
      expect(seen[0]).toMatchObject({ url: "http://backend.internal:3000/me/chat/tickets", method: "POST" });
      expect(seen[0]?.body).toEqual({ state: STATE, ...flags });
      expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
      expect(seen[0]?.headers.has("cookie")).toBe(false);
      expect(seen[0]?.signal).toBe(signal);
    }
  });

  test("chatTicket maps documented refusals and throws for unknown or unavailable responses", async () => {
    const ended = over(401, problem(401, "no_session")).accounts;
    expect(await ended.chatTicket(TOKEN, STATE, { stepUp: false }, deadline())).toEqual({
      ok: false,
      code: "login.session_ended",
      sessionEnded: true,
    });
    for (const { status, code, expected } of [
      { status: 403, code: "passkey_required", expected: "security.passkey_required" },
      { status: 403, code: "passkey_missing", expected: "security.passkey_missing" },
      { status: 403, code: "chat_closed", expected: "chat.closed" },
      { status: 503, code: "chat_unavailable", expected: "chat.unavailable" },
    ]) {
      const refused = over(status, problem(status, code)).accounts;
      expect(await refused.chatTicket(TOKEN, STATE, { stepUp: false }, deadline())).toEqual({
        ok: false,
        code: expected,
      });
    }
    await expect(
      over(503, problem(503, "made_up")).accounts.chatTicket(TOKEN, STATE, { stepUp: false }, deadline()),
    ).rejects.toThrow("service.unavailable");
    const failed = respondWith(() => {
      throw new TypeError("synthetic backend unavailable");
    }).accounts;
    await expect(failed.chatTicket(TOKEN, STATE, { stepUp: false }, deadline())).rejects.toThrow("service.unavailable");
  });

  test("chatCount sends the supplied session and deadline without a cookie", async () => {
    const { accounts, seen } = over(200, { unread: 0 });
    const signal = deadline();
    expect(await accounts.chatCount(TOKEN, signal)).toBe(0);
    expect(seen[0]).toMatchObject({
      url: "http://backend.internal:3000/me/chat/count",
      method: "GET",
      body: undefined,
    });
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(seen[0]?.signal).toBe(signal);
  });

  test.each([
    { label: "positive count", body: { unread: 3 }, expected: 3 },
    {
      label: "safe integer upper boundary",
      body: { unread: Number.MAX_SAFE_INTEGER },
      expected: Number.MAX_SAFE_INTEGER,
    },
    { label: "unknown count", body: { unread: null }, expected: null },
    { label: "negative count", body: { unread: -1 }, expected: null },
    { label: "fractional count", body: { unread: 1.5 }, expected: null },
    { label: "unsafe count", body: { unread: Number.MAX_SAFE_INTEGER + 1 }, expected: null },
    { label: "numeric string", body: { unread: "3" }, expected: null },
    { label: "missing count", body: {}, expected: null },
  ])("chatCount preserves the null policy for $label", async ({ body, expected }) => {
    expect(await over(200, body).accounts.chatCount(TOKEN, deadline())).toBe(expected);
  });

  test("chatCount returns null for HTTP refusals, malformed JSON and transport failures", async () => {
    expect(await over(401, problem(401, "no_session")).accounts.chatCount(TOKEN, deadline())).toBeNull();
    expect(await over(503, problem(503, "made_up")).accounts.chatCount(TOKEN, deadline())).toBeNull();
    const malformed = respondWith(
      () => new Response("{", { headers: { "content-type": "application/json" } }),
    ).accounts;
    expect(await malformed.chatCount(TOKEN, deadline())).toBeNull();
    const failed = respondWith(() => {
      throw new TypeError("synthetic backend unavailable");
    }).accounts;
    expect(await failed.chatCount(TOKEN, deadline())).toBeNull();
  });

  test("chatSetup forwards the session and deadline for every known state", async () => {
    for (const state of ["not_started", "key_saved", "ready", "needs_attention"]) {
      const { accounts, seen } = over(200, { state });
      const signal = deadline();
      expect(await accounts.chatSetup(TOKEN, signal)).toBe(state);
      expect(seen[0]).toMatchObject({
        url: "http://backend.internal:3000/me/chat/setup",
        method: "GET",
        body: undefined,
      });
      expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
      expect(seen[0]?.headers.has("cookie")).toBe(false);
      expect(seen[0]?.signal).toBe(signal);
    }
  });

  test("chatSetup returns null for missing or unknown states and unavailable answers", async () => {
    for (const body of [{}, { state: "future_state" }]) {
      expect(await over(200, body).accounts.chatSetup(TOKEN, deadline())).toBeNull();
    }
    expect(await over(401, problem(401, "no_session")).accounts.chatSetup(TOKEN, deadline())).toBeNull();
    const malformed = respondWith(
      () => new Response("{", { headers: { "content-type": "application/json" } }),
    ).accounts;
    expect(await malformed.chatSetup(TOKEN, deadline())).toBeNull();
    const failed = respondWith(() => {
      throw new TypeError("synthetic backend unavailable");
    }).accounts;
    expect(await failed.chatSetup(TOKEN, deadline())).toBeNull();
  });

  test("chatPasskeys retains its request deadline and absence of cookies", async () => {
    const { accounts, seen } = over(200, { data: [] });
    const signal = deadline();
    expect(await accounts.chatPasskeys(TOKEN, signal)).toEqual({ ok: true, passkeys: [] });
    expect(seen[0]).toMatchObject({
      url: "http://backend.internal:3000/me/chat/passkeys",
      method: "GET",
      body: undefined,
    });
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(seen[0]?.signal).toBe(signal);
  });

  test("removeChatPasskey retains its request deadline and absence of cookies", async () => {
    const { accounts, seen } = over(204);
    const signal = deadline();
    expect(await accounts.removeChatPasskey(TOKEN, PASSKEY, signal)).toEqual({ ok: true });
    expect(seen[0]).toMatchObject({
      url: `http://backend.internal:3000/me/chat/passkeys/${PASSKEY}`,
      method: "DELETE",
      body: undefined,
    });
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(seen[0]?.signal).toBe(signal);
  });

  test("deleteChatHistory retains its request deadline and absence of cookies", async () => {
    const { accounts, seen } = over(204);
    const signal = deadline();
    expect(await accounts.deleteChatHistory(TOKEN, signal)).toEqual({ ok: true });
    expect(seen[0]).toMatchObject({
      url: "http://backend.internal:3000/me/chat/history",
      method: "DELETE",
      body: undefined,
    });
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(seen[0]?.signal).toBe(signal);
  });

  test("chat passkey and history operations return refusals and throw on transport failure", async () => {
    const ended = over(401, problem(401, "no_session")).accounts;
    const expected = { ok: false, code: "login.session_ended", sessionEnded: true };
    expect(await ended.chatPasskeys(TOKEN, deadline())).toEqual(expected);
    expect(await ended.removeChatPasskey(TOKEN, PASSKEY, deadline())).toEqual(expected);
    expect(await ended.deleteChatHistory(TOKEN, deadline())).toEqual(expected);
    const failed = respondWith(() => {
      throw new TypeError("synthetic backend unavailable");
    }).accounts;
    await expect(failed.chatPasskeys(TOKEN, deadline())).rejects.toThrow("service.unavailable");
    await expect(failed.removeChatPasskey(TOKEN, PASSKEY, deadline())).rejects.toThrow("service.unavailable");
    await expect(failed.deleteChatHistory(TOKEN, deadline())).rejects.toThrow("service.unavailable");
  });
});
