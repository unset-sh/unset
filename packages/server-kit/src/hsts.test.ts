import { describe, expect, test } from "bun:test";
import { ConfigError, defineConfig, hstsFields, hstsHeader, loadConfig } from "./index.ts";

const schema = defineConfig(hstsFields);
const load = (env: Record<string, string>) => loadConfig(schema, env, { onUnknownKeys: () => undefined });

function refused(env: Record<string, string>): readonly { key: string; reason: string }[] {
  try {
    load(env);
  } catch (error) {
    if (error instanceof ConfigError) return error.problems;
    throw error;
  }
  throw new Error("expected loadConfig to refuse");
}

describe("hstsHeader", () => {
  test("defaults to one day with subdomains and no preload", () => {
    expect(hstsHeader(load({}))).toBe("max-age=86400; includeSubDomains");
  });

  test("gives production's preload form", () => {
    const env = { HSTS_MAX_AGE_S: "63072000", HSTS_INCLUDE_SUBDOMAINS: "true", HSTS_PRELOAD: "true" };
    expect(hstsHeader(load(env))).toBe("max-age=63072000; includeSubDomains; preload");
  });

  test("leaves subdomains out when asked", () => {
    expect(hstsHeader(load({ HSTS_INCLUDE_SUBDOMAINS: "false" }))).toBe("max-age=86400");
  });

  test.each([
    { HSTS_PRELOAD: "true" },
    { HSTS_PRELOAD: "true", HSTS_MAX_AGE_S: "31535999" },
    { HSTS_PRELOAD: "true", HSTS_MAX_AGE_S: "31536000", HSTS_INCLUDE_SUBDOMAINS: "false" },
  ])("refuses preload without its minimums: %j", (env) => {
    expect(refused(env)).toEqual([{ key: "HSTS_PRELOAD", reason: "invalid" }]);
  });

  test("accepts preload at exactly a year with subdomains", () => {
    expect(hstsHeader(load({ HSTS_PRELOAD: "true", HSTS_MAX_AGE_S: "31536000" }))).toBe(
      "max-age=31536000; includeSubDomains; preload",
    );
  });
});
