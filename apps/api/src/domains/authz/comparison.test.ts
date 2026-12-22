import { describe, expect, test } from "bun:test";
import { compareAuthorizers, type ComparisonReport } from "./comparison.ts";
import { type Authorizer, type Decision, ownProfile, principalOf } from "./index.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const VISITOR = principalOf(null);
const PAGE = ownProfile(DID as never);

const answering = (may: Authorizer["may"], ready = true): Authorizer => ({ may, ready: async () => ready });
const always = (decision: Decision) => answering(async () => decision);

/** A comparison that reports on the next turn, and what it reports. */
function compared(decides: Authorizer, other: Authorizer, atOnce = 2) {
  const reported = Promise.withResolvers<ComparisonReport>();
  return {
    authorizer: compareAuthorizers(decides, other, reported.resolve, { atOnce, everyMs: 20 }),
    report: reported.promise,
  };
}

describe("two authorizers compared", () => {
  test("the first one's answer is given, and each difference counted by action and answers alone", async () => {
    const { authorizer, report } = compared(always("allow"), always("deny"));
    expect(await authorizer.may(VISITOR, "read", PAGE)).toBe("allow");
    expect(await authorizer.may(VISITOR, "read", PAGE)).toBe("allow");
    expect(await report).toEqual({
      compared: 2,
      skipped: 0,
      differences: [{ action: "profile_read", decided: "allow", other: "deny", count: 2 }],
    });
    expect(JSON.stringify(await report)).not.toContain("did:");
  });

  test("the same answer is no difference", async () => {
    const { authorizer, report } = compared(always("deny"), always("deny"));
    expect(await authorizer.may(VISITOR, "read", PAGE)).toBe("deny");
    expect(await report).toEqual({ compared: 1, skipped: 0, differences: [] });
  });

  test("a second one that never answers holds nobody up, and is asked no more than a few times at once", async () => {
    let asked = 0;
    const { authorizer, report } = compared(
      always("allow"),
      answering(() => {
        asked += 1;
        return new Promise(() => undefined);
      }),
    );
    for (let i = 0; i < 5; i += 1) expect(await authorizer.may(VISITOR, "read", PAGE)).toBe("allow");
    expect(asked).toBe(2);
    expect(await report).toEqual({ compared: 0, skipped: 3, differences: [] });
  });

  test("a second one that fails, at once or later, is counted as unavailable", async () => {
    const failing = [
      answering(() => {
        throw new Error("at once");
      }),
      answering(async () => {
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
    const authorizer = compareAuthorizers(broken, always("allow"), () => undefined);
    // Each failure leaves room for the next one to be compared.
    for (let i = 0; i < 3; i += 1) expect(authorizer.may(VISITOR, "read", PAGE)).rejects.toThrow("down");
    expect(await authorizer.ready()).toBe(false);
  });
});
