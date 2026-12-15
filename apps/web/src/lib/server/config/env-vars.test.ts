// Each field as a SvelteKit environment variable: a secret comes only from its file, a refusal names a reason and
// never the value, and while SvelteKit builds no variable is read.
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { ConfigError, int, optionalSecretFile, secretFile, str } from "@unset-sh/server-kit";
import { envVars, fieldValues, readVariables } from "./env-vars.ts";

const fields = { NAME: str(), PORT: int({ min: 1024, max: 65535, default: 8080 }), KEY: secretFile({ minBytes: 32 }) };
const KEY = "k".repeat(32);

function secretPath(text: string): string {
  const path = join(mkdtempSync(join(tmpdir(), "env-vars-")), "key");
  writeFileSync(path, text);
  chmodSync(path, 0o600);
  return path;
}

const problems = (env: Record<string, string>) => {
  try {
    readVariables(fields, env);
    return [];
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return error.problems;
  }
};

describe("envVars", () => {
  test("a_secret_file_is_its_FILE_variable_and_the_plain_name_is_refused", () => {
    const variables = envVars(fields, { building: false });
    expect(Object.keys(variables).sort()).toEqual(["KEY", "KEY_FILE", "NAME", "PORT"]);
    const values = readVariables(fields, { NAME: "web", KEY_FILE: secretPath(`${KEY}\n`) });
    expect(fieldValues(fields, values)).toMatchObject({ NAME: "web", PORT: 8080 });
    expect((fieldValues(fields, values).KEY as { reveal(): string }).reveal()).toBe(KEY);
    expect(problems({ NAME: "web", KEY: KEY, KEY_FILE: secretPath(KEY) })).toEqual([
      { key: "KEY", reason: "forbidden_in_env" },
    ]);
  });

  test("every_refusal_at_once_by_reason_never_by_value", () => {
    const env = { PORT: "not-a-port-value", KEY_FILE: "/nonexistent/key" };
    expect(problems(env)).toEqual([
      { key: "NAME", reason: "missing" },
      { key: "PORT", reason: "invalid" },
      { key: "KEY_FILE", reason: "unreadable" },
    ]);
    try {
      readVariables(fields, env);
    } catch (error) {
      expect(String(error)).not.toContain("not-a-port-value");
    }
  });

  test("a_short_secret_file_is_invalid", () => {
    expect(problems({ NAME: "web", KEY_FILE: secretPath("short") })).toEqual([{ key: "KEY_FILE", reason: "invalid" }]);
  });

  test("an_optional_secret_file_may_be_unset", () => {
    const optional = { KEY: optionalSecretFile({ minBytes: 32 }) };
    expect(fieldValues(optional, readVariables(optional, {}))).toEqual({ KEY: undefined });
  });

  test("while_building_no_variable_is_read", () => {
    const { NAME, PORT, KEY, KEY_FILE } = envVars(fields, { building: true });
    expect(NAME.schema(undefined)).toBeUndefined();
    expect(PORT.schema("80")).toBeUndefined();
    expect(KEY.schema("k".repeat(32))).toBeUndefined();
    expect(KEY_FILE.schema("/nonexistent/key")).toBeUndefined();
  });
});
