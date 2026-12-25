import { describe, expect, test } from "bun:test";
import { lexiconCheckedCall, xrpcOutput } from "./test-deps/xrpc-output.ts";

const READ = "sh.unset.plugin.profile.read";
const profile = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", displayName: "Ada" };

describe("an XRPC answer held to its output lexicon", () => {
  test("passes an answer the lexicon allows, unchanged", () => {
    expect(xrpcOutput(READ, profile)).toBe(profile);
    expect(xrpcOutput("sh.unset.plugin.notify", {})).toEqual({});
  });

  test("fails a field of the wrong type, a missing required field or a value past a limit", () => {
    expect(() => xrpcOutput(READ, { ...profile, displayName: 7 })).toThrow(/output lexicon/u);
    expect(() => xrpcOutput(READ, {})).toThrow(/output lexicon/u);
    expect(() => xrpcOutput(READ, { ...profile, did: "nobody" })).toThrow(/output lexicon/u);
    expect(() => xrpcOutput("sh.unset.plugin.storage.read", { key: "x".repeat(129) })).toThrow(/output lexicon/u);
  });

  test("fails a missing answer, and a name that is no method", () => {
    expect(() => xrpcOutput("sh.unset.plugin.notify", undefined)).toThrow(/output lexicon/u);
    expect(() => xrpcOutput("sh.unset.plugin.event.profileChanged", {})).toThrow(/not an XRPC method/u);
    expect(() => xrpcOutput("app.bsky.actor.getProfile", {})).toThrow(/not an XRPC method/u);
  });

  test("checks only the successful answers of a call", async () => {
    const call = lexiconCheckedCall(async (operation: unknown) =>
      operation === READ ? { ok: true as const, value: { did: 1 } } : { ok: false as const },
    );
    expect(await call("sh.unset.plugin.notify", {})).toEqual({ ok: false });
    await expect(call(READ, {})).rejects.toThrow(/output lexicon/u);
  });
});
