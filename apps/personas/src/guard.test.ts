import { describe, expect, test } from "bun:test";
import { isAllowed, stagingProblem } from "./guard.ts";

const allowed = ["staging.unset.sh", "staging.unset.cc", "staging.unset.ac", ".staging.unset.ac"];

describe("isAllowed", () => {
  test("takes exact hosts and dotted suffixes only", () => {
    expect(isAllowed("staging.unset.sh", allowed)).toBe(true);
    expect(isAllowed("maya.staging.unset.ac", allowed)).toBe(true);
    expect(isAllowed("unset.sh", allowed)).toBe(false);
    expect(isAllowed("evilstaging.unset.sh", allowed)).toBe(false);
    expect(isAllowed("staging.unset.sh.example.com", allowed)).toBe(false);
  });
});

describe("stagingProblem", () => {
  const web = new URL("https://staging.unset.sh");
  test("passes a staging setup", () => {
    expect(stagingProblem([web, new URL("https://staging.unset.ac")], allowed)).toBeNull();
  });
  test("refuses production in the allowed list or as an origin", () => {
    expect(stagingProblem([web], [...allowed, "unset.sh"])).toContain("unset.sh is not a staging host");
    expect(stagingProblem([new URL("https://unset.sh")], allowed)).toContain("not an allowed https origin");
  });
  test("refuses plain http and an empty list", () => {
    expect(stagingProblem([new URL("http://staging.unset.sh")], allowed)).not.toBeNull();
    expect(stagingProblem([web], [])).toBe("no allowed hosts");
  });
});
