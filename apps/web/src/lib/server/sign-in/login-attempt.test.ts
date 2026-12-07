// login-attempt.ts: only a value this key signed counts, and two mints are different clients.
import { describe, expect, test } from "vitest";
import { cookieValue, putCookie } from "./cookies.ts";
import {
  LOGIN_ATTEMPT,
  LOGIN_ATTEMPT_S,
  loginAttemptSigningKey,
  mintLoginAttempt,
  verifiedLoginAttempt,
} from "./login-attempt.ts";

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
    expect(verifiedLoginAttempt(`${"a".repeat(43)}.1700000000.${"b".repeat(43)}`, key)).toBeNull();
    const [left, issued, right] = value.split(".");
    expect(verifiedLoginAttempt(`${"c".repeat(43)}.${issued}.${right}`, key)).toBeNull();
    expect(verifiedLoginAttempt(`${left}.${issued}.${"c".repeat(43)}`, key)).toBeNull();
    expect(verifiedLoginAttempt(`${left}.${right}`, key)).toBeNull();
    expect(mintLoginAttempt(key)).not.toBe(value);
  });

  test("a_key_counts_for_a_day_from_its_signed_minting_time", () => {
    const minted = 1_800_000_000;
    const value = mintLoginAttempt(key, minted);
    expect(verifiedLoginAttempt(value, key, minted)).not.toBeNull();
    expect(verifiedLoginAttempt(value, key, minted + LOGIN_ATTEMPT_S - 1)).not.toBeNull();
    expect(verifiedLoginAttempt(value, key, minted + LOGIN_ATTEMPT_S)).toBeNull();
    expect(verifiedLoginAttempt(value, key, minted - 60)).not.toBeNull();
    expect(verifiedLoginAttempt(value, key, minted - 61)).toBeNull();
    const [id, , sig] = value.split(".");
    expect(verifiedLoginAttempt(`${id}.${minted + 3600}.${sig}`, key, minted + LOGIN_ATTEMPT_S)).toBeNull();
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
