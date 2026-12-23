// The shared Postgres keys with their own loopback check and a default user, as the chat door and the indexer read
// them; the API's own reading, with its egress classifier, is tested in apps/api libs/postgres/config.test.ts.
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigError, defineConfig, loadConfig } from "./index.ts";
import { connectionOf, poolFields, postgresFields } from "./postgres.ts";

const passwordFile = join(mkdtempSync(join(tmpdir(), "unset-server-kit-pg-")), "password");
writeFileSync(passwordFile, "a-test-password-of-enough-bytes\n");
const schema = defineConfig({ ...postgresFields({ user: "door" }), ...poolFields({ max: 10, default: 5 }) });
const load = (overrides: Record<string, string> = {}) =>
  loadConfig(
    schema,
    { PG_HOST: "postgres", PG_DATABASE: "unset", PG_PASSWORD_FILE: passwordFile, PG_SSLMODE: "disable", ...overrides },
    { onUnknownKeys: () => undefined },
  );

test("the default user and pool size apply, and the connection names every option", () => {
  const cfg = load();
  expect([cfg.PG_USER, cfg.PG_POOL_MAX, cfg.PG_CONNECT_TIMEOUT_S]).toEqual(["door", 5, 5]);
  expect(connectionOf(cfg)).toEqual({
    hostname: "postgres",
    port: 5432,
    database: "unset",
    username: "door",
    password: "a-test-password-of-enough-bytes",
    tls: false,
  });
  expect(() => load({ PG_POOL_MAX: "11" })).toThrow(ConfigError);
});

test("plain TCP reaches only a service name or a loopback literal", () => {
  expect(load({ PG_HOST: "127.0.0.1" }).PG_SSLMODE).toBe("disable");
  for (const host of ["localhost", "localhost.internal", "10.0.0.5", "db.example.org"]) {
    expect(() => load({ PG_HOST: host })).toThrow(ConfigError);
    expect(load({ PG_HOST: host, PG_SSLMODE: "verify-full" }).PG_SSLMODE).toBe("verify-full");
  }
});
