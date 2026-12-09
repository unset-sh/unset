import { describe, expect, test } from "bun:test";
import { inspect } from "node:util";
import { authSecretsFile } from "./secrets.ts";

const A = "a".repeat(32);
const B = "b".repeat(40);
const parse = (raw: string) => authSecretsFile().parse(raw);

describe("authSecretsFile", () => {
  test("reads Better Auth's versioned list, newest first", () => {
    const secrets = parse(`2:${B}, 1:${A}\n`);
    expect(secrets?.current).toBe(2);
    expect(secrets?.reveal()).toEqual([
      { version: 2, value: B },
      { version: 1, value: A },
    ]);
  });

  test("refuses a malformed, short, repeated or oversized list", () => {
    for (const raw of [
      "",
      A,
      `x:${A}`,
      `-1:${A}`,
      `1.5:${A}`,
      `1:${"a".repeat(31)}`,
      `1:${A},1:${B}`,
      `1:${A},`,
      [1, 2, 3, 4, 5].map((v) => `${v}:${A}`).join(","),
    ])
      expect(parse(raw)).toBeUndefined();
  });

  test("never prints a secret", () => {
    const secrets = parse(`1:${A}`);
    for (const shown of [String(secrets), JSON.stringify(secrets), inspect(secrets)]) expect(shown).not.toContain(A);
  });
});
