// web.ts: backend over https takes web's three TLS files; plain http takes none, and only in dev and test:
// mutual TLS between web and backend, staging included, and staging runs as prod.
import { describe, expect, test } from "vitest";
import { schema } from "./web.ts";
import { ConfigError, loadConfig } from "@unset-sh/server-kit";

const TLS = ["BACKEND_TLS_CERT", "BACKEND_TLS_KEY", "BACKEND_TLS_CA"] as const;
const KEYS = ["BACKEND_URL", ...TLS];
const all = Object.fromEntries(TLS.map((key) => [key, { reveal: () => "pem" }]));

/** The backend keys whose rule fails for `config`. */
const refused = (config: Record<string, unknown>) =>
  schema.rules.filter((rule) => KEYS.includes(rule.key) && !rule.holds(config as never)).map((rule) => rule.key);

describe("backend settings", () => {
  test("prod_needs_https_with_all_three_files", () => {
    expect(refused({ UNSET_ENV: "prod", BACKEND_URL: "http://backend:8080" })).toEqual(KEYS);
    expect(refused({ UNSET_ENV: "prod", BACKEND_URL: "https://backend.internal" })).toEqual(KEYS);
    expect(refused({ UNSET_ENV: "prod", BACKEND_URL: "https://backend.internal", ...all })).toEqual([]);
  });

  test("dev_and_test_may_use_plain_http_without_files", () => {
    for (const env of ["dev", "test"]) {
      expect(refused({ UNSET_ENV: env, BACKEND_URL: "http://127.0.0.1:8080" })).toEqual([]);
      expect(refused({ UNSET_ENV: env, BACKEND_URL: "http://127.0.0.1:8080", ...all })).toEqual(KEYS);
    }
  });

  test("a_partial_set_is_refused", () => {
    const partial = { BACKEND_URL: "https://backend.internal", BACKEND_TLS_CERT: all.BACKEND_TLS_CERT };
    expect(refused({ UNSET_ENV: "test", ...partial })).toEqual(KEYS);
  });
});

// The shared rate-limit store: unset, nothing else is set; set, it needs the password and the
// bucket key, and outside dev and test it is TLS.
const VALKEY = ["VALKEY_URL", "VALKEY_PASSWORD", "VALKEY_TLS_CA", "RATE_LIMIT_KEY"];
const secretValue = { reveal: () => "x".repeat(64) };
const valkeyRefused = (config: Record<string, unknown>) =>
  schema.rules.filter((rule) => VALKEY.includes(rule.key) && !rule.holds(config as never)).map((rule) => rule.key);

describe("shared rate-limit store settings", () => {
  const secrets = { VALKEY_PASSWORD: secretValue, RATE_LIMIT_KEY: secretValue };

  test("none_set_is_fine_and_a_secret_without_the_store_is_refused", () => {
    expect(valkeyRefused({ UNSET_ENV: "prod" })).toEqual([]);
    expect(valkeyRefused({ UNSET_ENV: "prod", RATE_LIMIT_KEY: secretValue })).toEqual(VALKEY);
    expect(valkeyRefused({ UNSET_ENV: "prod", VALKEY_TLS_CA: secretValue })).toEqual(VALKEY);
  });

  test("the_store_needs_its_password_and_the_bucket_key", () => {
    const url = "rediss://valkey.internal:6379/";
    expect(valkeyRefused({ UNSET_ENV: "prod", VALKEY_URL: url })).toEqual(VALKEY);
    expect(valkeyRefused({ UNSET_ENV: "prod", VALKEY_URL: url, VALKEY_PASSWORD: secretValue })).toEqual(VALKEY);
    expect(valkeyRefused({ UNSET_ENV: "prod", VALKEY_URL: url, ...secrets })).toEqual([]);
    expect(valkeyRefused({ UNSET_ENV: "prod", VALKEY_URL: url, ...secrets, VALKEY_TLS_CA: secretValue })).toEqual([]);
  });

  test("plain_redis_only_in_dev_and_test_and_never_with_a_ca", () => {
    const url = "redis://127.0.0.1:6379/";
    expect(valkeyRefused({ UNSET_ENV: "prod", VALKEY_URL: url, ...secrets })).toEqual(VALKEY);
    for (const env of ["dev", "test"]) {
      expect(valkeyRefused({ UNSET_ENV: env, VALKEY_URL: url, ...secrets })).toEqual([]);
      expect(valkeyRefused({ UNSET_ENV: env, VALKEY_URL: url, ...secrets, VALKEY_TLS_CA: secretValue })).toEqual(
        VALKEY,
      );
    }
  });

  test("the_user_is_an_acl_name", () => {
    const field = schema.fields.VALKEY_USER;
    expect(field.parse("web")).toBe("web");
    expect(field.parse("a b")).toBeUndefined();
    expect(field.parse("Web")).toBeUndefined();
  });

  test("the_url_never_carries_credentials", () => {
    const field = schema.fields.VALKEY_URL;
    expect(field.parse("rediss://valkey.internal:6379/")).toBe("rediss://valkey.internal:6379/");
    expect(field.parse("rediss://:pw@valkey.internal:6379/")).toBeUndefined();
    expect(field.parse("https://valkey.internal/")).toBeUndefined();
  });
});

describe("listen address", () => {
  const env = {
    UNSET_ENV: "test",
    UNSET_SERVICE: "web",
    UNSET_COMMIT: "c".repeat(40),
    LISTEN_PORT: "3000",
    PUBLIC_ORIGIN: "https://unset.test",
    HTTP_ALLOWED_HOSTS: "unset.test",
    TRUSTED_PROXY_MODE: "socket",
    BACKEND_URL: "http://127.0.0.1:9",
  };

  test("defaults_to_ipv4_loopback", () => {
    expect(loadConfig(schema, env).LISTEN_HOST).toBe("127.0.0.1");
  });

  test.each(["127.0.0.1", "::1", "0.0.0.0", "::", "192.0.2.7"])("accepts_explicit_ip %s", (host) => {
    expect(loadConfig(schema, { ...env, LISTEN_HOST: host }).LISTEN_HOST).toBe(host);
  });

  test.each(["localhost", "127.0.0.1:3000", "[::1]", "999.1.1.1", " 127.0.0.1", "fe80::1%lo0"])(
    "refuses_ambiguous_address %s",
    (host) => {
      expect(() => loadConfig(schema, { ...env, LISTEN_HOST: host })).toThrow(
        new ConfigError([{ key: "LISTEN_HOST", reason: "invalid" }]),
      );
    },
  );
});

describe("chat origin", () => {
  const env = {
    UNSET_ENV: "prod",
    UNSET_SERVICE: "web",
    UNSET_COMMIT: "c".repeat(40),
    LISTEN_PORT: "3000",
    PUBLIC_ORIGIN: "https://unset.test",
    HTTP_ALLOWED_HOSTS: "unset.test",
    TRUSTED_PROXY_MODE: "socket",
    BACKEND_URL: "http://127.0.0.1:9",
  };
  const test_env = { ...env, UNSET_ENV: "test" };

  test("is_optional_and_an_origin", () => {
    expect(loadConfig(schema, test_env).CHAT_ORIGIN).toBeUndefined();
    expect(loadConfig(schema, { ...test_env, CHAT_ORIGIN: "https://unset.cc" }).CHAT_ORIGIN).toBe("https://unset.cc");
    for (const value of ["https://unset.cc/", "https://unset.cc/dm", "unset.cc"]) {
      expect(() => loadConfig(schema, { ...test_env, CHAT_ORIGIN: value }), value).toThrow(ConfigError);
    }
  });

  test("plain_http_only_in_dev_and_test", () => {
    expect(loadConfig(schema, { ...test_env, CHAT_ORIGIN: "http://127.0.0.1:4000" }).CHAT_ORIGIN).toBe(
      "http://127.0.0.1:4000",
    );
    // prod with this env breaks the backend rule too; only the chat key is asserted here.
    expect(() => loadConfig(schema, { ...env, CHAT_ORIGIN: "http://127.0.0.1:4000" })).toThrow(
      expect.objectContaining({
        problems: expect.arrayContaining([{ key: "CHAT_ORIGIN", reason: "invalid" }]) as unknown[],
      }) as Error,
    );
  });

  test("never_web's_own_origin", () => {
    expect(() => loadConfig(schema, { ...test_env, CHAT_ORIGIN: "https://unset.test" })).toThrow(
      expect.objectContaining({ problems: [{ key: "CHAT_ORIGIN", reason: "same_origin" }] }),
    );
    expect(() => loadConfig(schema, { ...test_env, CHAT_ORIGIN: "https://unset.test:443" })).toThrow(ConfigError);
    expect(loadConfig(schema, { ...test_env, CHAT_ORIGIN: "https://chat.unset.test" }).CHAT_ORIGIN).toBe(
      "https://chat.unset.test",
    );
  });
});
