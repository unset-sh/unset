import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "@unset-sh/server-kit";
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
const listenFrom = (env: Record<string, string>) => listenOf(loadConfig(configSchema, env));

describe("listenOf", () => {
  test("with_the_three_files_it_listens_on_every_interface_over_mutual_tls", () => {
    expect(listenFrom({ ...all, UNSET_ENV: "prod" })).toEqual({
      hostname: "0.0.0.0",
      port: 8090,
      probePort: 8091,
      commit: "0".repeat(40),
      env: "prod",
      tls: { cert: "CERT", key: "KEY", ca: "CA", requestCert: true, rejectUnauthorized: true },
    });
  });

  test("without_tls_only_dev_and_test_start_and_only_on_loopback", () => {
    expect(listenFrom({ UNSET_ENV: "dev" })).toEqual({
      hostname: "127.0.0.1",
      port: 8090,
      probePort: 8091,
      commit: "0".repeat(40),
      env: "dev",
    });
    expect(listenFrom({ UNSET_ENV: "test", PORT: "9000" })).toMatchObject({ port: 9000 });
    for (const env of [{}, { UNSET_ENV: "prod" }, { UNSET_ENV: "staging" }]) {
      expect(() => listenFrom(env)).toThrow();
    }
  });

  test("some_but_not_all_tls_files_or_a_bad_port_refuse_to_start", () => {
    expect(() => listenFrom({ UNSET_ENV: "dev", INTERNAL_TLS_CERT_FILE: cert })).toThrow();
    expect(() => listenFrom({ ...all, PORT: "0" })).toThrow();
    expect(() => listenFrom({ ...all, PROBE_PORT: "x" })).toThrow();
  });
});
