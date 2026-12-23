// Each field as a SvelteKit environment variable: a secret comes only from its file, a refusal names a reason and
// never the value, and while SvelteKit builds no variable is read.
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { defineConfig, type Fields, int, loadConfig, optionalSecretFile, secretFile, str } from "@unset-sh/server-kit";
import { envVars, fieldValues } from "./env-vars.ts";

const fields = { NAME: str(), PORT: int({ min: 1024, max: 65535, default: 8080 }), KEY: secretFile({ minBytes: 32 }) };
const KEY = "k".repeat(32);

function secretPath(text: string): string {
  const path = join(mkdtempSync(join(tmpdir(), "env-vars-")), "key");
  writeFileSync(path, text);
  chmodSync(path, 0o600);
  return path;
}

/** Every variable over `env`, as SvelteKit runs them when the app starts: the values, and each refusal by its reason. */
function started<F extends Fields>(of: F, env: Record<string, string>) {
  const values: Record<string, unknown> = {};
  const refused: Record<string, string> = {};
  const variables: Record<string, { schema: (raw: string | undefined) => unknown }> = envVars(of, { building: false });
  for (const [key, { schema }] of Object.entries(variables)) {
    try {
      values[key] = schema(env[key]);
    } catch (error) {
      refused[key] = String(error);
    }
  }
  return { config: fieldValues(of, values), refused };
}

describe("envVars", () => {
  test("a_secret_file_is_its_FILE_variable_and_the_plain_name_is_refused", () => {
    expect(Object.keys(envVars(fields, { building: false })).sort()).toEqual(["KEY", "KEY_FILE", "NAME", "PORT"]);
    const { config, refused } = started(fields, { NAME: "web", KEY_FILE: secretPath(`${KEY}\n`) });
    expect(refused).toEqual({});
    expect(config).toMatchObject({ NAME: "web", PORT: 8080 });
    expect((config.KEY as { reveal(): string }).reveal()).toBe(KEY);
    expect(started(fields, { NAME: "web", KEY: KEY, KEY_FILE: secretPath(KEY) }).refused).toEqual({
      KEY: "Error: forbidden_in_env",
    });
  });

  test("a_refusal_is_a_reason_never_the_value", () => {
    expect(started(fields, { PORT: "not-a-port-value", KEY_FILE: "/nonexistent/key" }).refused).toEqual({
      NAME: "Error: missing",
      PORT: "Error: invalid",
      KEY_FILE: "Error: unreadable",
    });
  });

  test("the_app_and_the_server_before_it_read_the_same_settings", () => {
    const env = { NAME: "web", PORT: "3000", KEY_FILE: secretPath(KEY) };
    const { KEY: secret, ...plain } = loadConfig(defineConfig(fields), env);
    const { KEY: read, ...app } = started(fields, env).config;
    expect(app).toEqual(plain);
    expect((read as typeof secret).reveal()).toBe(secret.reveal());
  });

  test("a_short_secret_file_is_invalid", () => {
    expect(started(fields, { NAME: "web", KEY_FILE: secretPath("short") }).refused).toEqual({
      KEY_FILE: "Error: invalid",
    });
  });

  test("an_optional_secret_file_may_be_unset", () => {
    const optional = { KEY: optionalSecretFile({ minBytes: 32 }) };
    expect(started(optional, {})).toEqual({ config: { KEY: undefined }, refused: {} });
  });

  test("while_building_no_variable_is_read", () => {
    const { NAME, PORT, KEY, KEY_FILE } = envVars(fields, { building: true });
    expect(NAME.schema(undefined)).toBeUndefined();
    expect(PORT.schema("80")).toBeUndefined();
    expect(KEY.schema("k".repeat(32))).toBeUndefined();
    expect(KEY_FILE.schema("/nonexistent/key")).toBeUndefined();
  });
});
