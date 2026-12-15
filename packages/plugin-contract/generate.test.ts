import { expect, test } from "bun:test";
import { grantFor } from "./generate.ts";

test("a grant is the lexicon's NSID after sh.unset.plugin., in snake case", () => {
  expect(grantFor("sh.unset.plugin.profile.read")).toBe("profile_read");
  expect(grantFor("sh.unset.plugin.notify")).toBe("notify");
  expect(grantFor("sh.unset.plugin.event.profileChanged")).toBe("event_profile_changed");
});

test("the generated contract and model match the lexicons", () => {
  const run = Bun.spawnSync([process.execPath, `${import.meta.dirname}/generate.ts`, "--check"]);
  expect(run.stderr.toString()).toBe("");
  expect(run.exitCode).toBe(0);
});
