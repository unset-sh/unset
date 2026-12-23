import { describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { areFriends } from "./friendships.ts";
import type { Outcome, State } from "./types.ts";

const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const B = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;

const sides =
  (mine: Outcome<State>, theirs: Outcome<State>) =>
  async (me: Did): Promise<Outcome<State>> =>
    me === A ? mine : theirs;
const accepted: Outcome<State> = { ok: true, value: "accepted" };

describe("areFriends", () => {
  test("holds only when both sides accepted", async () => {
    expect(await areFriends(sides(accepted, accepted), A, B)).toBe(true);
    expect(await areFriends(sides(accepted, { ok: true, value: "pending" }), A, B)).toBe(false);
    expect(await areFriends(sides({ ok: true, value: "none" }, accepted), A, B)).toBe(false);
  });

  test("a side that cannot be read counts as not friends", async () => {
    expect(await areFriends(sides(accepted, { ok: false, failure: "pds_unreachable" }), A, B)).toBe(false);
  });

  test("asks about the friend kind on both sides", async () => {
    const asked: string[] = [];
    await areFriends(async (me, other, kind) => (asked.push(`${me}>${other}:${kind}`), accepted), A, B);
    expect(asked.sort()).toEqual([`${A}>${B}:friend`, `${B}>${A}:friend`]);
  });
});
