import { describe, expect, test } from "bun:test";
import { compareAuthorizers, type ComparisonCounts } from "./comparison.ts";
import { type Authorizer, type Decision, ownProfile, principalOf } from "./index.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const VISITOR = principalOf(null);
const PAGE = ownProfile(DID as never);

const answering = (may: Authorizer["may"], ready = true): Authorizer => ({ may, ready: async () => ready });
const always = (decision: Decision) => answering(async () => decision);

/** The second one, answering as `may` does, or wrongly for want of a verified level. */
const second =
  (may: Authorizer["may"], unverified = false) =>
  async (...asked: Parameters<Authorizer["may"]>) => ({
    decision: await may(...asked),
    unverified,
  });
const answers = (decision: Decision, unverified = false) => second(async () => decision, unverified);

/** A comparison that reports on the next turn, and what it reports. */
function compared(decides: Authorizer, other: Parameters<typeof compareAuthorizers>[1], everyMs = 20) {
  const reported = Promise.withResolvers<ComparisonCounts>();
  const wider: string[] = [];
  return {
    authorizer: compareAuthorizers(
      decides,
      other,
      { counts: reported.resolve, wider: (action) => void wider.push(action) },
      { atOnce: 2, everyMs },
    ),
    report: reported.promise,
    wider,
  };
}

describe("two authorizers compared", () => {
  test("the first one's answer is given, and each difference counted by action and answers alone", async () => {
    const { authorizer, report } = compared(always("allow"), answers("deny"));
    expect(await authorizer.may(VISITOR, "read", PAGE)).toBe("allow");
    expect(await authorizer.may(VISITOR, "read", PAGE)).toBe("allow");
    expect(await report).toEqual({
      compared: 2,
      skipped: 0,
      unverified: 0,
      differences: [{ action: "profile_read", decided: "allow", other: "deny", count: 2 }],
    });
    expect(JSON.stringify(await report)).not.toContain("did:");
  });

  test("the same answer is no difference", async () => {
    const { authorizer, report } = compared(always("deny"), answers("deny"));
    expect(await authorizer.may(VISITOR, "read", PAGE)).toBe("deny");
    expect(await report).toEqual({ compared: 1, skipped: 0, unverified: 0, differences: [] });
  });

  test("a second one that never answers holds nobody up, and is asked no more than a few times at once", async () => {
    const { authorizer, report } = compared(
      always("allow"),
      second(() => {
        return new Promise(() => undefined);
      }),
    );
    for (let i = 0; i < 5; i += 1) expect(await authorizer.may(VISITOR, "read", PAGE)).toBe("allow");
    expect(await report).toEqual({ compared: 0, skipped: 3, unverified: 0, differences: [] });
  });

  test("a second one that fails, at once or later, is counted as unavailable", async () => {
    const failing = [
      () => {
        throw new Error("at once");
      },
      second(async () => {
        throw new Error("later");
      }),
    ];
    for (const other of failing) {
      const { authorizer, report } = compared(always("deny"), other);
      expect(await authorizer.may(VISITOR, "read", PAGE)).toBe("deny");
      expect((await report).differences).toEqual([
        { action: "profile_read", decided: "deny", other: "unavailable", count: 1 },
      ]);
    }
  });

  test("the first one's failure is its caller's, and readiness is the first one's", async () => {
    const broken = answering(async () => {
      throw new Error("down");
    }, false);
    const authorizer = compareAuthorizers(broken, answers("allow"), {
      counts: () => undefined,
      wider: () => undefined,
    });
    // Each failure leaves room for the next one to be compared.
    for (let i = 0; i < 3; i += 1) await expect(authorizer.may(VISITOR, "read", PAGE)).rejects.toThrow("down");
    expect(await authorizer.ready()).toBe(false);
  });

  test("a denial for want of a verified level is counted on its own", async () => {
    const { authorizer, report } = compared(always("allow"), answers("deny", true));
    await authorizer.may(VISITOR, "read", PAGE);
    expect(await report).toEqual({ compared: 1, skipped: 0, unverified: 1, differences: [] });
  });

  test("that the second would open what is denied is told at once, once for each action until the next counts", async () => {
    const { authorizer, wider } = compared(always("deny"), answers("allow"), 60_000);
    for (let i = 0; i < 3; i += 1) {
      await authorizer.may(VISITOR, "read", PAGE);
      await Bun.sleep(0);
    }
    await authorizer.may(VISITOR, "update", PAGE);
    await Bun.sleep(0);
    expect(wider).toEqual(["profile_read", "profile_update"]);
    await authorizer.finish();
    await authorizer.may(VISITOR, "read", PAGE);
    await Bun.sleep(0);
    expect(wider).toEqual(["profile_read", "profile_update", "profile_read"]);
    const other = compared(always("allow"), answers("deny"), 60_000);
    await other.authorizer.may(VISITOR, "read", PAGE);
    await other.authorizer.finish();
    expect(other.wider).toEqual([]);
  });

  test("finishing reports what was counted, with the comparison still running", async () => {
    const late = Promise.withResolvers<Decision>();
    const { authorizer, report } = compared(
      always("allow"),
      second(() => late.promise),
      60_000,
    );
    await authorizer.may(VISITOR, "read", PAGE);
    const finished = authorizer.finish();
    late.resolve("deny");
    await finished;
    expect(await Promise.race([report, "nothing reported"])).toMatchObject({
      compared: 1,
      differences: [{ action: "profile_read", decided: "allow", other: "deny", count: 1 }],
    });
  });
});
