import { expect, test } from "bun:test";
import { matchesEnd } from "./recovery-key.ts";

test("only the key's last four characters pass the check, spaces aside", () => {
  const key = "EsTc LW2K PGiF wKEo";
  expect(matchesEnd("wKEo", key)).toBe(true);
  expect(matchesEnd(" wK Eo ", key)).toBe(true);
  expect(matchesEnd("wkeo", key)).toBe(false);
  expect(matchesEnd("KEo", key)).toBe(false);
});
