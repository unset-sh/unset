import { expect, test } from "bun:test";
import { createLogger } from "../shared/log/index.ts";
import { reportComparison } from "./authz.ts";

test("the comparison logs counts, the action and the two answers, and nothing about anyone", () => {
  const lines: string[] = [];
  const log = createLogger({
    service: "backend",
    commit: "0".repeat(40),
    env: "test",
    write: (line) => void lines.push(line),
  });
  const report = reportComparison(log);
  report.wider("profile_read");
  report.counts({
    compared: 7,
    skipped: 2,
    unverified: 4,
    differences: [
      { action: "installation_event_profile_changed", decided: "unavailable", other: "deny", count: 3 },
      { action: "profile_read_signed_in", decided: "allow", other: "unavailable", count: 1 },
    ],
  });
  expect(lines.map((line) => JSON.parse(line) as object)).toMatchObject([
    { event: "authz.wider", kind: "profile_read" },
    { event: "authz.compared", count: 7 },
    { event: "authz.compare_skipped", count: 2 },
    { event: "authz.compare_unverified", count: 4 },
    { event: "authz.differs", kind: "installation_event_profile_changed", reason: "unavailable_deny", count: 3 },
    { event: "authz.differs", kind: "profile_read_signed_in", reason: "allow_unavailable", count: 1 },
  ]);
});
