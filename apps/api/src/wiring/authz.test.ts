import { describe, expect, test } from "bun:test";
import type { AuthzFacts } from "../domains/authz/index.ts";
import type { Did } from "../domains/identity/index.ts";
import { createLogger } from "../shared/log/index.ts";
import { recordInBoth, reportComparison } from "./authz.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;

test("the comparison logs counts, the action and the two answers, and nothing about anyone", () => {
  const lines: string[] = [];
  const log = createLogger({
    service: "backend",
    commit: "0".repeat(40),
    env: "test",
    write: (line) => void lines.push(line),
  });
  reportComparison(log)({
    compared: 7,
    skipped: 2,
    differences: [
      { action: "installation_event_profile_changed", decided: "unavailable", other: "deny", count: 3 },
      { action: "profile_read_signed_in", decided: "allow", other: "unavailable", count: 1 },
    ],
  });
  expect(lines.map((line) => JSON.parse(line) as object)).toMatchObject([
    { event: "authz.compared", count: 7 },
    { event: "authz.compare_skipped", count: 2 },
    { event: "authz.differs", kind: "installation_event_profile_changed", reason: "unavailable_deny", count: 3 },
    { event: "authz.differs", kind: "profile_read_signed_in", reason: "allow_unavailable", count: 1 },
  ]);
});

describe("facts recorded in both", () => {
  const recorded = (failing?: "levels" | "openfga") => {
    const calls: string[] = [];
    const call = (store: "levels" | "openfga", what: string) => async () => {
      calls.push(`${store} ${what}`);
      if (failing === store) throw new Error(store);
    };
    const facts: AuthzFacts = recordInBoth(
      { recordProfileVisibility: call("levels", "level"), forgetMember: call("levels", "forget") },
      {
        recordProfileOwner: call("openfga", "profile owner"),
        recordAccountOwner: call("openfga", "account owner"),
        recordProfileVisibility: call("openfga", "level"),
        forgetMember: call("openfga", "forget"),
      },
    );
    return { calls, facts };
  };

  test("a level and an erasure reach both", async () => {
    const { calls, facts } = recorded();
    await facts.recordProfileVisibility(DID, "public");
    await facts.forgetMember(DID);
    expect(calls).toEqual(["levels level", "openfga level", "levels forget", "openfga forget"]);
  });

  test.each(["levels", "openfga"] as const)("when %s fails, the caller is told", async (store) => {
    const { facts } = recorded(store);
    expect(facts.recordProfileVisibility(DID, "owner-only")).rejects.toThrow(store);
    expect(facts.forgetMember(DID)).rejects.toThrow(store);
  });
});
