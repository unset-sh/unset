import { expect, test } from "bun:test";

import { firstMemory } from "./memory.ts";
import { CAST } from "./personas/index.ts";
import { jordan } from "./personas/jordan.ts";
import { maya } from "./personas/maya.ts";
import { aboutMe } from "./prompt.ts";

test("a tester knows the others and may meet anyone else as a person would, taking no for an answer", () => {
  const text = aboutMe(maya, firstMemory(maya, CAST), CAST);
  expect(text).toContain("Kenji");
  expect(text).not.toContain("Leave everyone else on unset alone");
  expect(text).toContain("Take no for an answer");
});

test("once a person ignores, declines or blocks them, every tester stops all contact, Jordan included", () => {
  expect(aboutMe(maya, firstMemory(maya, CAST), CAST)).toContain("stop contacting them altogether");
  expect(aboutMe(jordan, firstMemory(jordan, CAST), CAST)).toContain("never try that person again");
});
