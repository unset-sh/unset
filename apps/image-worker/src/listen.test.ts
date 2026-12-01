import { describe, expect, test } from "bun:test";
import { listenFrom } from "./listen.ts";

const files: Record<string, string> = { "/c": "CERT", "/k": "KEY", "/a": "CA" };
const read = (path: string) => files[path] ?? "";
const all = { INTERNAL_TLS_CERT_FILE: "/c", INTERNAL_TLS_KEY_FILE: "/k", INTERNAL_TLS_CLIENT_CA_FILE: "/a" };

describe("listenFrom", () => {
  test("with_the_three_files_it_listens_on_every_interface_over_mutual_tls", () => {
    expect(listenFrom({ ...all, UNSET_ENV: "prod" }, read)).toEqual({
      ok: true,
      hostname: "0.0.0.0",
      port: 8090,
      probePort: 8091,
      tls: { cert: "CERT", key: "KEY", ca: "CA", requestCert: true, rejectUnauthorized: true },
    });
  });

  test("without_tls_only_dev_and_test_start_and_only_on_loopback", () => {
    expect(listenFrom({ UNSET_ENV: "dev" }, read)).toEqual({
      ok: true,
      hostname: "127.0.0.1",
      port: 8090,
      probePort: 8091,
    });
    expect(listenFrom({ UNSET_ENV: "test", PORT: "9000" }, read)).toMatchObject({ ok: true, port: 9000 });
    for (const env of [{}, { UNSET_ENV: "prod" }, { UNSET_ENV: "staging" }]) {
      expect(listenFrom(env, read).ok).toBe(false);
    }
  });

  test("some_but_not_all_tls_files_or_a_bad_port_refuse_to_start", () => {
    expect(listenFrom({ UNSET_ENV: "dev", INTERNAL_TLS_CERT_FILE: "/c" }, read).ok).toBe(false);
    expect(listenFrom({ ...all, PORT: "0" }, read).ok).toBe(false);
    expect(listenFrom({ ...all, PROBE_PORT: "x" }, read).ok).toBe(false);
  });
});
