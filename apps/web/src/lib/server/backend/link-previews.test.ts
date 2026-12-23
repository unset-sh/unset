import { expect, test } from "vitest";
import { deadline, over, problem, TOKEN } from "./accounts-test-fixtures.ts";

test.each([
  [502, "link_unreadable", "link.unreadable"],
  [503, "link_unavailable", "link.unavailable"],
  [503, "busy", "link.busy"],
] as const)("a preview refused with %i %s is %s", async (status, code, expected) => {
  const { accounts } = over(status, problem(status, code));
  expect(await accounts.linkPreview(TOKEN, "https://news.example/a", deadline())).toEqual({
    ok: false,
    code: expected,
  });
});
