// Shared reads: one backend call per read and token in a page request, none shared outside one or across tokens.
import { describe, expect, test } from "vitest";
import { type ReadsHolder, sharedReads } from "./shared-reads.ts";

function counting() {
  const calls: string[] = [];
  const target = {
    profile: async (token: string) => {
      calls.push(`profile ${token}`);
      return { ok: true as const, token };
    },
    saveProfile: async (token: string) => {
      calls.push(`save ${token}`);
      return { ok: true as const };
    },
  };
  return { calls, target };
}

describe("shared reads", () => {
  test("a page request reads each thing once per token", async () => {
    const { calls, target } = counting();
    const note: ReadsHolder = { reads: new Map() };
    const accounts = sharedReads(target, ["profile"], () => note);
    const [one, two] = await Promise.all([accounts.profile("a"), accounts.profile("a")]);
    await accounts.profile("b");
    expect(one).toBe(two);
    expect(calls).toEqual(["profile a", "profile b"]);
  });

  test("a method not named is never shared", async () => {
    const { calls, target } = counting();
    const note: ReadsHolder = { reads: new Map() };
    const accounts = sharedReads(target, ["profile"], () => note);
    await accounts.saveProfile("a");
    await accounts.saveProfile("a");
    expect(calls).toEqual(["save a", "save a"]);
  });

  test("a request that keeps no reads (a form post) asks every time", async () => {
    const { calls, target } = counting();
    const accounts = sharedReads(target, ["profile"], () => ({}));
    await accounts.profile("a");
    await accounts.profile("a");
    expect(calls).toEqual(["profile a", "profile a"]);
  });

  test("requests do not share", async () => {
    const { calls, target } = counting();
    let note: ReadsHolder = { reads: new Map() };
    const accounts = sharedReads(target, ["profile"], () => note);
    await accounts.profile("a");
    note = { reads: new Map() };
    await accounts.profile("a");
    expect(calls).toEqual(["profile a", "profile a"]);
  });
});
