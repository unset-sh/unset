// The recovery key wrapped for a chat passkey: only that passkey's PRF output, for that credential and user, opens it;
// the sign-in challenge is the door's own; and adding a passkey wraps only when there is an output to wrap with.
import { describe, expect, test } from "bun:test";
import { signInChallenge as doorChallenge } from "../../../chat-door/src/domain/passkey.ts";
import {
  addPasskey,
  type Authenticator,
  linkPasskey,
  signInChallenge,
  ticketGate,
  toBase64url,
  unwrapKey,
  wrapKey,
} from "./passkey-unlock.ts";

const KEY = "EsTc 1234 abcd EFGH 5678 ijkl MNOP 9012 qrst UVWX 3456 yzAB";
const USER = "@abcdefghijklmnopqrstuvwx:unset.cc";
const prf = (fill: number) => new Uint8Array(32).fill(fill);

describe("wrapping", () => {
  test("the same output, credential and user unwrap the key; anything else gets nothing", async () => {
    const wrapped = await wrapKey(prf(1), "cred-1", USER, KEY);
    expect(wrapped).not.toContain("EsTc");
    expect(await unwrapKey(prf(1), "cred-1", USER, wrapped)).toBe(KEY);
    expect(await unwrapKey(prf(2), "cred-1", USER, wrapped)).toBeNull();
    expect(await unwrapKey(prf(1), "cred-2", USER, wrapped)).toBeNull();
    expect(await unwrapKey(prf(1), "cred-1", "@other:unset.cc", wrapped)).toBeNull();
    const flipped = `${wrapped.slice(0, -2)}${wrapped.at(-2) === "A" ? "B" : "A"}${wrapped.at(-1)}`;
    expect(await unwrapKey(prf(1), "cred-1", USER, flipped)).toBeNull();
    expect(await unwrapKey(prf(1), "cred-1", USER, "short")).toBeNull();
    // A fresh IV each time.
    expect(await wrapKey(prf(1), "cred-1", USER, KEY)).not.toBe(wrapped);
  });
});

describe("the sign-in ticket", () => {
  const ticketWith = (claims: object) => `h.${toBase64url(new TextEncoder().encode(JSON.stringify(claims)))}.s`;

  test("the page reads the gate and derives the challenge the door checks", async () => {
    expect(ticketGate(ticketWith({ jti: "j1", gate: "door" }))).toEqual({ jti: "j1", gate: "door" });
    expect(ticketGate(ticketWith({ jti: "j1", gate: "open" }))).toBeNull();
    expect(ticketGate("not a ticket")).toBeNull();
    expect(toBase64url(await signInChallenge("j1"))).toBe(doorChallenge("j1"));
  });
});

describe("adding a passkey", () => {
  const authenticator = (output: Uint8Array | null): Authenticator => ({
    get: () => Promise.reject(new Error("unused")),
    create: () => Promise.resolve({ response: { id: "cred-9" }, prf: output }),
  });

  test("with a PRF output the key goes wrapped; without one, the passkey goes alone", async () => {
    const kept: (string | null)[] = [];
    const keep = (_: unknown, wrapped: string | null) => Promise.resolve((kept.push(wrapped), "added" as const));
    expect(await addPasskey(authenticator(prf(3)), keep, new Uint8Array(32), USER, KEY)).toBe("added");
    expect(await unwrapKey(prf(3), "cred-9", USER, kept[0] ?? "")).toBe(KEY);
    expect(await addPasskey(authenticator(null), keep, new Uint8Array(32), USER, KEY)).toBe("no_prf");
    expect(kept[1]).toBeNull();
    const cancelled: Authenticator = { ...authenticator(null), create: () => Promise.resolve(null) };
    expect(await addPasskey(cancelled, keep, new Uint8Array(32), USER, KEY)).toBe("failed");
  });
});

describe("linking the unset.sh passkey", () => {
  const web = (output: Uint8Array | null, salts: Uint8Array[] = []): Authenticator => ({
    get: (_challenge, salt) =>
      Promise.resolve((salts.push(salt), output === null ? null : { response: { id: "web-1" }, prf: output })),
    create: () => Promise.reject(new Error("unused")),
  });
  const SALT = new Uint8Array(32).fill(6);

  test("asks with the member's salt and sends the key wrapped for that passkey", async () => {
    const sent: string[] = [];
    const salts: Uint8Array[] = [];
    const link = (_: unknown, wrapped: string) => Promise.resolve((sent.push(wrapped), "added" as const));
    expect(await linkPasskey(web(prf(4), salts), SALT, link, new Uint8Array(32), USER, KEY)).toBe("added");
    expect(salts).toEqual([SALT]);
    expect(await unwrapKey(prf(4), "web-1", USER, sent[0] ?? "")).toBe(KEY);
  });

  test("no salt, a cancelled prompt or no PRF output leaves it to a chat passkey, sending nothing", async () => {
    const link = () => Promise.reject(new Error("nothing to send"));
    expect(await linkPasskey(web(prf(4)), null, link, new Uint8Array(32), USER, KEY)).toBeNull();
    expect(await linkPasskey(web(null), SALT, link, new Uint8Array(32), USER, KEY)).toBeNull();
    const noPrf: Authenticator = { ...web(null), get: () => Promise.resolve({ response: { id: "web-1" }, prf: null }) };
    expect(await linkPasskey(noPrf, SALT, link, new Uint8Array(32), USER, KEY)).toBeNull();
  });
});
