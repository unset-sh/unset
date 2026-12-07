// The recovery key wrapped for a chat passkey: only that passkey's PRF output, for that credential and user, opens it;
// the sign-in challenge is the door's own; and adding a passkey wraps only when there is an output to wrap with.
import { describe, expect, test } from "bun:test";
import { signInChallenge as doorChallenge } from "../../../chat-door/src/domain/passkey.ts";
import {
  addPasskey,
  type Authenticator,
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
