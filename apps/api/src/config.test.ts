// config.ts: the internal API's TLS is all three files or none, and none only in dev and test:
// mutual TLS between web and backend, staging included, and staging runs as prod.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigError, loadConfig } from "@unset-sh/server-kit";
import { backendConfig, indexerConfig, oauthRedirectUri, pluginWorkerConfig } from "./config.ts";

const TLS = ["INTERNAL_TLS_CERT", "INTERNAL_TLS_KEY", "INTERNAL_TLS_CLIENT_CA"] as const;

/** The keys the TLS rules report invalid for `config`. */
const refused = (config: Record<string, unknown>) =>
  backendConfig.rules
    .filter((rule) => (TLS as readonly string[]).includes(rule.key))
    .filter((rule) => !rule.holds(config as never))
    .map((rule) => rule.key);

const all = Object.fromEntries(TLS.map((key) => [key, { reveal: () => "pem" }]));

describe("internal TLS settings", () => {
  test("prod_refuses_to_start_without_tls", () => {
    expect(refused({ UNSET_ENV: "prod" })).toEqual([...TLS]);
    expect(refused({ UNSET_ENV: "prod", ...all })).toEqual([]);
  });

  test("dev_and_test_may_serve_plain_http_or_tls", () => {
    for (const env of ["dev", "test"]) {
      expect(refused({ UNSET_ENV: env })).toEqual([]);
      expect(refused({ UNSET_ENV: env, ...all })).toEqual([]);
    }
  });

  test("a_partial_set_is_refused_everywhere", () => {
    for (const env of ["dev", "test", "prod"]) {
      expect(refused({ UNSET_ENV: env, INTERNAL_TLS_CERT: all.INTERNAL_TLS_CERT })).toEqual([...TLS]);
    }
  });
});

describe("OpenFGA URL", () => {
  const holds = (config: Record<string, unknown>) =>
    backendConfig.rules.find((rule) => rule.key === "OPENFGA_URL")?.holds(config as never) ?? false;

  test("dev_and_test_may_use_plain_http", () => {
    for (const env of ["dev", "test"]) {
      expect(holds({ UNSET_ENV: env, OPENFGA_URL: "http://127.0.0.1:8080/" })).toBe(true);
      expect(holds({ UNSET_ENV: env, OPENFGA_URL: "https://openfga.internal/" })).toBe(true);
    }
  });

  test("prod_refuses_plain_http", () => {
    expect(holds({ UNSET_ENV: "prod", OPENFGA_URL: "http://127.0.0.1:8080/" })).toBe(false);
    expect(holds({ UNSET_ENV: "prod", OPENFGA_URL: "https://openfga.internal/" })).toBe(true);
    expect(holds({ OPENFGA_URL: "http://openfga.internal/" })).toBe(false);
  });
});

describe("OAuth deployment settings", () => {
  const rule = () => backendConfig.rules.find((entry) => entry.key === "WEB_ORIGIN");

  test("dev_and_test_keep_the_loopback_client_without_a_signing_key", () => {
    const holds = rule()?.holds;
    if (holds === undefined) throw new Error("WEB_ORIGIN has no rule");
    const answer = (origin: string) => holds({ UNSET_ENV: "dev", WEB_ORIGIN: origin } as never);
    expect(answer("http://127.0.0.1:5173")).toBe(true);
    expect(answer("http://127.0.0.1:1")).toBe(true);
    expect(answer("http://localhost:5173")).toBe(true);
    expect(answer("http://unset.localhost:5173")).toBe(false);
    expect(answer("http://127.0.0.1")).toBe(false);
    expect(answer("https://unset.example")).toBe(false);
  });

  test("a_localhost_web_is_called_back_on_127.0.0.1", () => {
    expect(oauthRedirectUri("http://localhost:3000")).toBe("http://127.0.0.1:3000/auth/callback");
    expect(oauthRedirectUri("http://127.0.0.1:3000")).toBe("http://127.0.0.1:3000/auth/callback");
    expect(oauthRedirectUri("https://unset.sh")).toBe("https://unset.sh/auth/callback");
  });

  test("https_requires_a_signing_key_and_prod_refuses_loopback", () => {
    const holds = rule()?.holds;
    if (holds === undefined) throw new Error("WEB_ORIGIN has no rule");
    const signed = { ATPROTO_OAUTH_KEYSET: { reveal: () => "unused" } };
    expect(holds({ UNSET_ENV: "prod", WEB_ORIGIN: "https://unset.example", ...signed } as never)).toBe(true);
    expect(holds({ UNSET_ENV: "prod", WEB_ORIGIN: "https://unset.example" } as never)).toBe(false);
    expect(holds({ UNSET_ENV: "prod", WEB_ORIGIN: "http://127.0.0.1:8080" } as never)).toBe(false);
    expect(holds({ UNSET_ENV: "prod", WEB_ORIGIN: "http://localhost:8080" } as never)).toBe(false);
    expect(holds({ UNSET_ENV: "test", WEB_ORIGIN: "http://127.0.0.1:8080", ...signed } as never)).toBe(false);
    expect(holds({ UNSET_ENV: "prod", WEB_ORIGIN: "https://unset.example:8443", ...signed } as never)).toBe(false);
  });

  test("the_field_parses_https_or_http_origins_without_a_path", () => {
    const parse = backendConfig.fields.WEB_ORIGIN.parse;
    expect(parse("http://127.0.0.1:5173")).toBe("http://127.0.0.1:5173");
    expect(parse("https://unset.example")).toBe("https://unset.example");
    expect(parse("http://127.0.0.1:5173/")).toBeUndefined();
  });
});

describe("PLC directory URL", () => {
  test("https_or_exactly_the_in_stack_plc_directory", () => {
    const parse = backendConfig.fields.PLC_URL.parse;
    expect(parse("https://plc.directory/")).toBe("https://plc.directory/");
    expect(parse("http://plc:2582")).toBe("http://plc:2582/");
    for (const raw of ["http://plc:2583", "http://evil:2582", "http://plc.directory", "http://plc:2582/x"]) {
      expect(parse(raw), raw).toBeUndefined();
    }
  });
});

describe("internal hosts", () => {
  test("outside_dev_and_test_only_our_own_pds_may_be_private", () => {
    const holds = backendConfig.rules.find((entry) => entry.key === "INTERNAL_HOSTS")?.holds;
    if (holds === undefined) throw new Error("INTERNAL_HOSTS has no rule");
    const stack = ["pds.local.unset.sh", "plc.local.unset.sh"];
    expect(holds({ UNSET_ENV: "dev", INTERNAL_HOSTS: stack } as never)).toBe(true);
    expect(holds({ UNSET_ENV: "test", INTERNAL_HOSTS: stack } as never)).toBe(true);
    expect(holds({ UNSET_ENV: "prod", INTERNAL_HOSTS: stack } as never)).toBe(false);
    expect(holds({ UNSET_ENV: "prod", INTERNAL_HOSTS: ["staging.unset.ac"] } as never)).toBe(true);
    expect(holds({ UNSET_ENV: "prod", INTERNAL_HOSTS: [] } as never)).toBe(true);
    const parse = backendConfig.fields.INTERNAL_HOSTS.parse;
    expect(parse("pds.local.unset.sh,plc.local.unset.sh")).toEqual(["pds.local.unset.sh", "plc.local.unset.sh"]);
    expect(parse("PDS.example")).toBeUndefined();
    expect(parse("10.0.0.1")).toBeUndefined();
  });
});

describe("chat settings", () => {
  const KEYS: string[] = ["CHAT_SERVER_URL", "CHAT_TICKET_SIGNING_KEY", "CHAT_DOOR_PUBLIC_KEY"];
  const refusedChat = (config: Record<string, unknown>) =>
    backendConfig.rules
      .filter((rule) => KEYS.includes(rule.key))
      .filter((rule) => !rule.holds(config as never))
      .map((rule): string => rule.key);
  const pem = { reveal: () => "pem" };
  const keys = { CHAT_TICKET_SIGNING_KEY: pem, CHAT_DOOR_PUBLIC_KEY: "d".repeat(43) };

  test("none at all is chat off, anywhere", () => {
    expect(refusedChat({ UNSET_ENV: "prod" })).toEqual([]);
  });

  test("a partial set is refused", () => {
    expect(refusedChat({ UNSET_ENV: "dev", CHAT_SERVER_URL: "http://synapse:8008/" })).toEqual(KEYS);
    expect(refusedChat({ UNSET_ENV: "dev", ...keys })).toEqual(KEYS);
  });

  test("the homeserver on the internal network with both keys is chat on", () => {
    expect(refusedChat({ UNSET_ENV: "prod", CHAT_SERVER_URL: "http://synapse:8008/", ...keys })).toEqual([]);
  });
  test("chat needs the media bucket too, since Synapse always keeps files there", () => {
    const MEDIA: string[] = ["CHAT_MEDIA_URL", "CHAT_MEDIA_ACCESS_KEY", "CHAT_MEDIA_SECRET_KEY"];
    const refusedMedia = (config: Record<string, unknown>) =>
      backendConfig.rules
        .filter((rule) => MEDIA.includes(rule.key) && !rule.holds(config as never))
        .map((rule): string => rule.key);
    const chat = { UNSET_ENV: "prod", CHAT_SERVER_URL: "http://synapse:8008/", ...keys };
    const media = { CHAT_MEDIA_URL: "http://rustfs:9000/", CHAT_MEDIA_ACCESS_KEY: pem, CHAT_MEDIA_SECRET_KEY: pem };
    expect(refusedMedia(chat)).toEqual(MEDIA);
    expect(refusedMedia({ ...chat, ...media })).toEqual([]);
    expect(refusedMedia({ UNSET_ENV: "prod" })).toEqual([]);
    expect(refusedMedia({ UNSET_ENV: "prod", ...media })).toEqual(MEDIA);
  });
});

describe("the queue Valkey", () => {
  const holds = (config: Record<string, unknown>) =>
    backendConfig.rules.filter((rule) => rule.key === "VALKEY_QUEUE_URL").every((rule) => rule.holds(config as never));

  test("may be left out in dev and test only, where the jobs then use the cache or do not run", () => {
    expect(["dev", "test", "prod"].map((UNSET_ENV) => holds({ UNSET_ENV }))).toEqual([true, true, false]);
    expect(holds({ UNSET_ENV: "prod", VALKEY_URL: "redis://valkey:6379" })).toBe(false);
  });

  test("stands beside a cache Valkey of the same scheme only", () => {
    expect(holds({ VALKEY_URL: "redis://valkey:6379", VALKEY_QUEUE_URL: "redis://valkey-queue:6379" })).toBe(true);
    expect(holds({ VALKEY_QUEUE_URL: "redis://valkey-queue:6379" })).toBe(false);
    expect(holds({ VALKEY_URL: "rediss://valkey:6379", VALKEY_QUEUE_URL: "redis://valkey-queue:6379" })).toBe(false);
  });

  test("takes its ACL user apart from a URL that carries no credentials", () => {
    expect(backendConfig.fields.VALKEY_QUEUE_URL.parse("redis://valkey-queue:6379")).toBe("redis://valkey-queue:6379");
    expect(backendConfig.fields.VALKEY_QUEUE_URL.parse("redis://api@valkey-queue:6379")).toBeUndefined();
    expect(backendConfig.fields.VALKEY_QUEUE_USER.parse("api")).toBe("api");
    expect(backendConfig.fields.VALKEY_QUEUE_USER.default).toBe("default");
    expect(pluginWorkerConfig.fields.VALKEY_USER.parse("plugin-worker")).toBe("plugin-worker");
    expect(pluginWorkerConfig.fields.VALKEY_USER.parse("a b")).toBeUndefined();
  });

  test("has its own password outside dev and test, and none without a queue", () => {
    const passwordHolds = (config: Record<string, unknown>) =>
      backendConfig.rules
        .filter((rule) => rule.key === "VALKEY_QUEUE_PASSWORD")
        .every((rule) => rule.holds(config as never));
    const queue = { UNSET_ENV: "prod", VALKEY_QUEUE_URL: "redis://api@valkey-queue:6379" };
    expect(passwordHolds(queue)).toBe(false);
    expect(passwordHolds({ ...queue, VALKEY_QUEUE_PASSWORD: "x".repeat(32) })).toBe(true);
    expect(passwordHolds({ ...queue, UNSET_ENV: "test" })).toBe(true);
    expect(passwordHolds({ UNSET_ENV: "prod", VALKEY_QUEUE_PASSWORD: "x".repeat(32) })).toBe(false);
  });
});

describe("Better Auth's secret", () => {
  const holds = (config: Record<string, unknown>) =>
    backendConfig.rules.every(
      (rule) => !["BETTER_AUTH_SECRET", "BETTER_AUTH_SECRETS"].includes(rule.key) || rule.holds(config as never),
    );

  test("is the single secret, the versioned list, or both, never neither", () => {
    expect(holds({ BETTER_AUTH_SECRET: "single" })).toBe(true);
    expect(holds({ BETTER_AUTH_SECRETS: "versioned" })).toBe(true);
    expect(holds({ BETTER_AUTH_SECRET: "single", BETTER_AUTH_SECRETS: "versioned" })).toBe(true);
    expect(holds({})).toBe(false);
  });
});

describe("the plugin worker", () => {
  test("holds no secret it shares with the API: no database role, OpenFGA, package store or API key", () => {
    const keys = Object.keys(pluginWorkerConfig.fields);
    for (const key of [
      "PG_PASSWORD",
      "PG_USER",
      "PG_AUTH_PASSWORD",
      "PG_POOL_MAX",
      "OPENFGA_URL",
      "OPENFGA_KEY",
      "PLUGIN_RUNNER_URL",
      "PLUGIN_STORE_URL",
      "PLUGIN_STORE_ACCESS_KEY",
      "PLUGIN_STORE_SECRET_KEY",
      "PLUGIN_PACKAGES",
      "INTERNAL_HOSTS",
      "BETTER_AUTH_SECRET",
      "SEAL_KEYRING",
      "ATPROTO_OAUTH_KEYSET",
      "SERVICE_SIGNING_KEY",
      "CHAT_TICKET_SIGNING_KEY",
      "CHAT_ERASE_SIGNING_KEY",
      "CHAT_MEDIA_SECRET_KEY",
      "MAIL_SMTP_URL",
      "PLUGIN_DATA_SECRET_KEY",
      "INTERNAL_TLS_KEY",
    ])
      expect(keys).not.toContain(key);
    expect(keys).toContain("PLUGIN_WORKER_SIGNING_KEY");
    expect(keys).toContain("API_INTERNAL_URL");
  });

  test("its TLS to the API is all three files over https, or none only in dev and test", () => {
    const refusedTls = (config: Record<string, unknown>) =>
      pluginWorkerConfig.rules
        .filter((rule) => ["API_TLS_CERT", "API_TLS_KEY", "API_CA", "API_INTERNAL_URL"].includes(rule.key))
        .filter((rule) => !rule.holds(config as never))
        .map((rule) => rule.key);
    const files = { API_TLS_CERT: {}, API_TLS_KEY: {}, API_CA: {} };
    expect(refusedTls({ UNSET_ENV: "prod", API_INTERNAL_URL: "https://api:8080", ...files })).toEqual([]);
    expect(refusedTls({ UNSET_ENV: "prod", API_INTERNAL_URL: "http://api:8080", ...files })).toHaveLength(4);
    expect(refusedTls({ UNSET_ENV: "prod", API_INTERNAL_URL: "https://api:8080" })).toHaveLength(4);
    expect(refusedTls({ UNSET_ENV: "dev", API_INTERNAL_URL: "http://api:8080" })).toEqual([]);
  });
});

describe("text classifier", () => {
  const refusedKeys = (config: Record<string, unknown>) =>
    backendConfig.rules
      .filter((rule) => rule.key.startsWith("TEXT_CLASSIFIER_"))
      .filter((rule) => !rule.holds(config as never))
      .map((rule) => rule.key);

  test("its address and the labels that flag come together, or neither", () => {
    expect(refusedKeys({ TEXT_CLASSIFIER_LABELS: [] })).toEqual([]);
    expect(refusedKeys({ TEXT_CLASSIFIER_URL: "http://text-classifier/", TEXT_CLASSIFIER_LABELS: ["toxic"] })).toEqual(
      [],
    );
    expect(refusedKeys({ TEXT_CLASSIFIER_URL: "http://text-classifier/", TEXT_CLASSIFIER_LABELS: [] })).toEqual([
      "TEXT_CLASSIFIER_URL",
      "TEXT_CLASSIFIER_LABELS",
    ]);
    expect(refusedKeys({ TEXT_CLASSIFIER_LABELS: ["toxic"] })).toEqual([
      "TEXT_CLASSIFIER_URL",
      "TEXT_CLASSIFIER_LABELS",
    ]);
  });
});

describe("the indexer", () => {
  test("logs in as `indexer` unless told otherwise, and holds nothing of the API's", () => {
    expect(indexerConfig.fields.PG_USER.default).toBe("indexer");
    const keys = Object.keys(indexerConfig.fields);
    for (const key of ["PG_AUTH_PASSWORD", "OPENFGA_KEY", "BETTER_AUTH_SECRET", "SEAL_KEYRING", "VALKEY_PASSWORD"])
      expect(keys).not.toContain(key);
  });
});

describe("the indexer's Tap password file", () => {
  const hex = "0123456789abcdefABCDEF0123456789".repeat(2);
  let directory: string;
  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), "unset-tap-password-"));
  });
  afterAll(() => rmSync(directory, { recursive: true, force: true }));

  /** Why boot refuses the password file, or undefined when it does not. */
  const refusal = (content: string | undefined, mode = 0o600) => {
    const file = join(directory, crypto.randomUUID());
    if (content !== undefined) {
      writeFileSync(file, content);
      chmodSync(file, mode);
    }
    try {
      loadConfig(indexerConfig, { TAP_ADMIN_PASSWORD_FILE: file });
    } catch (error) {
      if (error instanceof ConfigError) return error.problems.find(({ key }) => key === "TAP_ADMIN_PASSWORD")?.reason;
      throw error;
    }
    return undefined;
  };
  /** Its rule runs only once every key has parsed, so the rest of the settings are valid here. */
  const load = (content: string) => {
    const file = join(directory, crypto.randomUUID());
    const other = join(directory, crypto.randomUUID());
    writeFileSync(file, content, { mode: 0o600 });
    writeFileSync(other, "p".repeat(64), { mode: 0o600 });
    return () =>
      loadConfig(indexerConfig, {
        UNSET_ENV: "test",
        UNSET_SERVICE: "indexer",
        UNSET_COMMIT: "1".repeat(40),
        LISTEN_PORT: "8080",
        PG_HOST: "postgres",
        PG_DATABASE: "unset",
        PG_SSLMODE: "disable",
        PG_PASSWORD_FILE: other,
        TAP_URL: "http://tap:2480",
        TAP_ADMIN_PASSWORD_FILE: file,
      }).TAP_ADMIN_PASSWORD.reveal();
  };

  test.each([
    ["no line end", hex],
    ["LF", `${hex}\n`],
    ["CRLF", `${hex}\r\n`],
  ])("is read without its line end: %s", (_, content) => {
    expect(load(content)()).toBe(hex);
  });

  test.each([
    ["too long", `${hex}0`],
    ["not hexadecimal", `${hex.slice(1)}g`],
    ["two line ends", `${hex}\n\n`],
    ["two lines", `${hex}\n${hex}\n`],
  ])("refuses boot when it is %s", (_, content) => {
    expect(load(content)).toThrow("TAP_ADMIN_PASSWORD invalid");
  });

  test.each([
    ["empty", "", 0o600, "missing"],
    ["whitespace only", " ".repeat(64), 0o600, "missing"],
    ["too short", hex.slice(1), 0o600, "invalid"],
    ["absent", undefined, 0o600, "unreadable"],
    ["not permitted", hex, 0o000, "unreadable"],
  ] as const)("refuses boot when it is %s", (_, content, mode, reason) => {
    expect(refusal(content, mode)).toBe(reason);
  });
});
