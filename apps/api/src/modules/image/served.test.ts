import { describe, expect, test } from "bun:test";
import { type CheckVerdicts, checkedRead } from "./served.ts";
import type { PictureCheck } from "./upload.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const FILE = new Uint8Array([82, 73, 70, 70]);
const found = async (_did: string) => ({ ok: true as const, bytes: FILE });
const missing = async (_did: string) => ({ ok: false as const, reason: "failed" as const });

function memory(): CheckVerdicts & { size: () => number } {
  const kept = new Map<string, "clear" | "refused">();
  return {
    get: async (hash) => kept.get(hash),
    set: async (hash, verdict) => void kept.set(hash, verdict),
    size: () => kept.size,
  };
}

describe("a picture read from the network", () => {
  test("is_served_once_the_check_clears_it_and_checked_only_once", async () => {
    let checks = 0;
    const check: PictureCheck = async () => {
      checks += 1;
      return "clear";
    };
    const read = checkedRead(found, check, memory());
    expect(await read(DID)).toEqual({ ok: true, bytes: FILE });
    expect(await read(DID)).toEqual({ ok: true, bytes: FILE });
    expect(checks).toBe(1);
  });

  test("is_not_found_when_the_check_refuses_it", async () => {
    const verdicts = memory();
    const read = checkedRead(found, async () => "refused", verdicts);
    expect(await read(DID)).toEqual({ ok: false, reason: "not_found" });
    expect(verdicts.size()).toBe(1);
  });

  test("is_not_served_without_a_check_or_an_answer_and_no_verdict_is_kept", async () => {
    const verdicts = memory();
    expect(await checkedRead(found, undefined, verdicts)(DID)).toEqual({ ok: false, reason: "unavailable" });
    expect(await checkedRead(found, async () => "unavailable", verdicts)(DID)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    const throwing: PictureCheck = () => Promise.reject(new Error("down"));
    expect(await checkedRead(found, throwing, verdicts)(DID)).toEqual({ ok: false, reason: "unavailable" });
    expect(verdicts.size()).toBe(0);
  });

  test("checks_again_when_the_verdicts_cannot_answer", async () => {
    const broken: CheckVerdicts = {
      get: () => Promise.reject(new Error("down")),
      set: () => Promise.reject(new Error("down")),
    };
    expect(await checkedRead(found, async () => "clear", broken)(DID)).toEqual({ ok: true, bytes: FILE });
  });

  test("passes_a_failed_read_through_unchecked", async () => {
    const read = checkedRead(missing, () => Promise.reject(new Error("not called")), memory());
    expect(await read(DID)).toEqual({ ok: false, reason: "failed" });
  });
});
