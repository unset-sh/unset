// login-attempt.ts: only a value this key signed counts, and two mints are different clients.
import { describe, expect, test } from "vitest";
import { cookieValue, putCookie } from "./cookies.ts";
import { LOGIN_ATTEMPT, loginAttemptSigningKey, mintLoginAttempt, verifiedLoginAttempt } from "./login-attempt.ts";

const key = new Uint8Array(32).fill(4);
const other = new Uint8Array(32).fill(5);

describe("login attempt cookie", () => {
  test("a_minted_value_checks_and_a_forged_one_does_not", () => {
    const value = mintLoginAttempt(key);
    expect(value).toMatch(LOGIN_ATTEMPT);
    const id = verifiedLoginAttempt(value, key);
    expect(id).not.toBeNull();
    expect(verifiedLoginAttempt(value, key)).toBe(id);
    expect(verifiedLoginAttempt(value, other)).toBeNull();
    expect(verifiedLoginAttempt(null, key)).toBeNull();
    expect(verifiedLoginAttempt(`${"a".repeat(43)}.${"b".repeat(43)}`, key)).toBeNull();
    const [left, right] = value.split(".");
    expect(verifiedLoginAttempt(`${"c".repeat(43)}.${right}`, key)).toBeNull();
    expect(verifiedLoginAttempt(`${left}.${"c".repeat(43)}`, key)).toBeNull();
    expect(mintLoginAttempt(key)).not.toBe(value);
  });

  test("the_process_key_is_stable_and_a_shared_key_replaces_it", () => {
    expect(loginAttemptSigningKey(undefined)).toBe(loginAttemptSigningKey(undefined));
    expect(loginAttemptSigningKey(new Uint8Array(8))).toBe(loginAttemptSigningKey(undefined));
    expect(loginAttemptSigningKey(key)).toBe(key);
  });

  test("the_cookie_round_trips_only_when_it_has_the_minted_shape", () => {
    const value = mintLoginAttempt(key);
    const written: string[] = [];
    const cookies = { set: (name: string, setValue: string) => written.push(`${name}=${setValue}`) } as never;
    putCookie(cookies, "attempt", value);
    expect(written).toEqual([`__Host-login_attempt=${value}`]);
    expect(cookieValue(`__Host-login_attempt=${value}`, "attempt")).toBe(value);
    expect(cookieValue(`__Host-login_attempt=${value}; __Host-login_attempt=${value}`, "attempt")).toBeNull();
    expect(() => putCookie(cookies, "attempt", "not-a-key")).toThrow(RangeError);
  });
});
