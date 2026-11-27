// cookies.ts: a cookie counts only when it is sent once and has its shape; a value that is not one is never written; the
// continue page only sends a browser to https (or http on a dev stack) with no credentials in the link.
import { describe, expect, test } from "vitest";
import {
  cookieValue,
  decodeTarget,
  encodeTarget,
  NONCE,
  newNonce,
  putCookie,
  putSessionCookie,
  safeTarget,
} from "./cookies.ts";

/** A token of backend's shape: 32 characters, a dot, a base64 HMAC-SHA-256. */
const TOKEN = `${"a".repeat(32)}.${"b+/".repeat(14)}c=`;

describe("sign-in cookies", () => {
  test("a_cookie_sent_twice_or_malformed_counts_as_none", () => {
    expect(cookieValue(`a=1; __Host-sid=${TOKEN}`, "session")).toBe(TOKEN);
    expect(cookieValue(`a=1; __Host-sid=${encodeURIComponent(TOKEN)}`, "session")).toBe(TOKEN);
    expect(cookieValue(`__Host-sid=${TOKEN}; __Host-sid=${TOKEN}`, "session")).toBeNull();
    // The API decides authenticity; web only checks transport.
    expect(cookieValue(`__Host-sid=${"a".repeat(32)}`, "session")).toBe("a".repeat(32));
    expect(cookieValue("__Host-sid=%E0%A4%A", "session")).toBeNull();
    expect(cookieValue("__Host-sid=a%20b", "session")).toBeNull();
    expect(cookieValue("__Host-sid=", "session")).toBeNull();
    expect(cookieValue("x__Host-sid=abc", "session")).toBeNull();
    expect(cookieValue(null, "nonce")).toBeNull();
  });

  test("session_tokens_are_opaque_but_bounded_and_safe_for_bearer_transport", () => {
    for (const token of ["opaque-token._~+/==", "/".repeat(1024)]) {
      expect(cookieValue(`__Host-sid=${encodeURIComponent(token)}`, "session")).toBe(token);
    }
    for (const token of ["", "é", "a b", "a\r\nb", "a\n", "a\r", "a\u2028", "a;b", "a=b", "=", "a".repeat(1025)]) {
      expect(cookieValue(`__Host-sid=${encodeURIComponent(token)}`, "session")).toBeNull();
    }
  });

  test("only_a_value_of_the_cookies_shape_is_written", () => {
    const written: string[] = [];
    const cookies = { set: (name: string, value: string) => written.push(`${name}=${value}`) } as never;
    putCookie(cookies, "nonce", newNonce());
    putSessionCookie(cookies, TOKEN, new Date(Date.now() + 86_400_000));
    expect(() => putSessionCookie(cookies, "a;b", new Date(Date.now() + 86_400_000))).toThrow(RangeError);
    expect(() => putCookie(cookies, "nonce", TOKEN)).toThrow(RangeError);
    expect(written).toHaveLength(2);
  });

  test("the_session_cookie_uses_the_api_expiry_without_a_lifetime_cap", () => {
    const written: { expires?: Date; maxAge?: number }[] = [];
    const cookies = {
      set: (_n: string, _v: string, options: { expires?: Date; maxAge?: number }) => written.push(options),
    } as never;
    const expires = new Date(Date.now() + 90 * 86_400_000);
    putSessionCookie(cookies, TOKEN, expires);
    expect(written[0]?.expires).toEqual(expires);
    expect(written[0]?.maxAge).toBeUndefined();
    expect(() => putSessionCookie(cookies, TOKEN, new Date("not a date"))).toThrow(RangeError);
  });

  test("a_nonce_is_32_random_bytes", () => {
    const [a, b] = [newNonce(), newNonce()];
    expect(a).toMatch(NONCE);
    expect(a).not.toBe(b);
  });

  test("the_target_round_trips_and_only_a_safe_link_is_kept", () => {
    const url = "https://pds.example/oauth/authorize?request_uri=urn%3Ax";
    expect(decodeTarget(encodeTarget(url))).toBe(url);
    expect(safeTarget(url, false)).toBe(url);
    expect(safeTarget("http://pds.example/a", false)).toBeNull();
    expect(safeTarget("http://pds.example/a", true)).toBe("http://pds.example/a");
    expect(safeTarget("https://user:pass@pds.example/", true)).toBeNull();
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "/relative", "not a url"]) {
      expect(safeTarget(bad, true)).toBeNull();
    }
  });
});
