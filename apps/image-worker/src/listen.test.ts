import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigError, loadConfig } from "@unset-sh/server-kit";
import { configSchema, listenOf } from "./listen.ts";

const dir = mkdtempSync(join(tmpdir(), "listen-"));
const file = (name: string, text: string) => {
  const path = join(dir, name);
  writeFileSync(path, text, { mode: 0o600 });
  return path;
};
const all = {
  INTERNAL_TLS_CERT_FILE: file("c", "CERT"),
  INTERNAL_TLS_KEY_FILE: file("k", "KEY"),
  INTERNAL_TLS_CLIENT_CA_FILE: file("a", "CA"),
};
const cert = all.INTERNAL_TLS_CERT_FILE;
const base = { UNSET_SERVICE: "image-worker", UNSET_COMMIT: "a".repeat(40), LISTEN_PORT: "8090" };
const listen = (env: Record<string, string>) => listenOf(loadConfig(configSchema, { ...base, ...env }));
const refused = (env: Record<string, string>) => () => loadConfig(configSchema, { ...base, ...env });

describe("listenOf", () => {
  test("with_the_three_files_it_listens_on_every_interface_over_mutual_tls", () => {
    expect(listen({ ...all, UNSET_ENV: "prod" })).toEqual({
      hostname: "0.0.0.0",
      port: 8090,
      probePort: 8091,
      tls: { cert: "CERT", key: "KEY", ca: "CA", requestCert: true, rejectUnauthorized: true },
    });
  });

  test("without_tls_only_dev_and_test_start_and_only_on_loopback", () => {
    expect(listen({ UNSET_ENV: "dev" })).toEqual({ hostname: "127.0.0.1", port: 8090, probePort: 8091 });
    expect(listen({ UNSET_ENV: "test", LISTEN_PORT: "9000" })).toMatchObject({ port: 9000 });
    for (const env of [{}, { UNSET_ENV: "prod" }, { UNSET_ENV: "staging" }]) {
      expect(refused(env)).toThrow(ConfigError);
    }
  });

  test("some_but_not_all_tls_files_a_bad_port_or_another_service_refuse_to_start", () => {
    expect(refused({ UNSET_ENV: "dev", INTERNAL_TLS_CERT_FILE: cert })).toThrow(ConfigError);
    expect(refused({ ...all, UNSET_ENV: "prod", LISTEN_PORT: "0" })).toThrow(ConfigError);
    expect(refused({ ...all, UNSET_ENV: "prod", PROBE_PORT: "x" })).toThrow(ConfigError);
    expect(refused({ ...all, UNSET_ENV: "prod", UNSET_SERVICE: "backend" })).toThrow(ConfigError);
    expect(refused({ ...all, UNSET_ENV: "prod", UNSET_COMMIT: "0".repeat(40) })).toThrow(ConfigError);
  });
});
