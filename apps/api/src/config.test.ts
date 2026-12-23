// config.ts: the internal API's TLS is all three files or none, and none only in dev and test:
// mutual TLS between web and backend, staging included, and staging runs as prod.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigError, loadConfig, Secret } from "@unset-sh/server-kit";
import { backendConfig, indexerConfig, oauthRedirectUri } from "./config.ts";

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

describe("plugins", () => {
  const KEYS = [
    "PLUGIN_RUNNER_URL",
    "PLUGIN_STORE_URL",
    "PLUGIN_STORE_ACCESS_KEY",
    "PLUGIN_STORE_SECRET_KEY",
    "PLUGIN_DATA_ACCESS_KEY",
    "PLUGIN_DATA_SECRET_KEY",
  ];
  const starts = (config: Record<string, unknown>) =>
    backendConfig.rules.filter((rule) => KEYS.includes(rule.key)).every((rule) => rule.holds(config as never));
  const set = Object.fromEntries(KEYS.map((key) => [key, "set"]));

  test("run with everything they need, the key to their stored values included, and without the runner not at all", () => {
    expect(starts({})).toBe(true);
    expect(starts(set)).toBe(true);
    for (const missing of KEYS.filter((key) => key !== "PLUGIN_RUNNER_URL"))
      expect(starts({ ...set, [missing]: undefined })).toBe(false);
    // Without the key to stored values, removing a plugin could not delete what it kept.
    expect(starts({ ...set, PLUGIN_DATA_ACCESS_KEY: undefined, PLUGIN_DATA_SECRET_KEY: undefined })).toBe(false);
  });
});

describe("the known-abuse picture list", () => {
  const KEYS = ["PICTURE_HASH_LIST", "EVIDENCE_PUBLIC_KEY"];
  const starts = (config: Record<string, unknown>) =>
    backendConfig.rules.filter((rule) => KEYS.includes(rule.key)).every((rule) => rule.holds(config as never));
  const list = { PICTURE_HASH_LIST: "/config/list.txt", EVIDENCE_PUBLIC_KEY: "A".repeat(43) };

  test("is needed to start where members are real", () => {
    expect(starts({ UNSET_ENV: "prod", WEB_ORIGIN: "https://unset.example" })).toBe(false);
    expect(starts({ UNSET_ENV: "prod", WEB_ORIGIN: "https://unset.example", ...list })).toBe(true);
  });

  test("is not needed where every account is a test account, and never goes without the evidence key", () => {
    expect(starts({ UNSET_ENV: "prod", WEB_ORIGIN: "https://unset.example", PICTURE_CHECK: "skip" })).toBe(true);
    expect(starts({ UNSET_ENV: "dev", WEB_ORIGIN: "http://localhost:3000" })).toBe(true);
    expect(starts({ UNSET_ENV: "test", WEB_ORIGIN: "https://web.test" })).toBe(true);
    expect(starts({ WEB_ORIGIN: "http://localhost:3000", PICTURE_HASH_LIST: list.PICTURE_HASH_LIST })).toBe(false);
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

describe("the API as the reader of Tap's channel", () => {
  const KEYS = ["TAP_URL", "TAP_ADMIN_PASSWORD", "PG_INDEXER_PASSWORD"] as const;
  const refusedKeys = (config: Record<string, unknown>) =>
    backendConfig.rules
      .filter((rule) => (KEYS as readonly string[]).includes(rule.key) && !rule.holds(config as never))
      .map((rule) => rule.key);
  const settings = {
    TAP_URL: "http://tap:2480",
    TAP_ADMIN_PASSWORD: new Secret("0a".repeat(32)),
    PG_INDEXER_PASSWORD: new Secret("p".repeat(16)),
  };

  test("is off unless told otherwise, and needs all of its settings", () => {
    expect(refusedKeys({})).toEqual([]);
    const { TAP_URL: _url, ...noAddress } = settings;
    const { TAP_ADMIN_PASSWORD: _password, ...noPassword } = settings;
    const { PG_INDEXER_PASSWORD: _login, ...noLogin } = settings;
    for (const part of [noAddress, noPassword, noLogin]) expect(refusedKeys(part)).toEqual([...KEYS]);
  });

  test("the login of the index alone is enough to compare it with members' PDSes", () => {
    expect(refusedKeys({ PG_INDEXER_PASSWORD: settings.PG_INDEXER_PASSWORD })).toEqual([]);
  });

  test("is refused while the index cannot tell that a record was deleted", () => {
    expect(refusedKeys(settings)).toEqual(["TAP_URL"]);
  });
});

describe("the indexer", () => {
  test("logs in as `indexer` unless told otherwise, and holds nothing of the API's", () => {
    expect(indexerConfig.fields.PG_USER.default).toBe("indexer");
    const keys = Object.keys(indexerConfig.fields);
    for (const key of ["PG_AUTH_PASSWORD", "BETTER_AUTH_SECRET", "SEAL_KEYRING", "VALKEY_PASSWORD"])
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
        WEB_ORIGIN: "http://localhost:3000",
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

describe("plugin settings", () => {
  const PLUGINS = [
    "RUNNER_URL",
    "STORE_URL",
    "STORE_ACCESS_KEY",
    "STORE_SECRET_KEY",
    "DATA_ACCESS_KEY",
    "DATA_SECRET_KEY",
  ];
  /** Whether the API starts with every plugin setting but these. */
  const startsWithout = (...left: readonly string[]) => {
    const config = Object.fromEntries(
      PLUGINS.filter((key) => !left.includes(key)).map((key) => [`PLUGIN_${key}`, "x"]),
    );
    const rules = backendConfig.rules.filter((rule) => rule.key.startsWith("PLUGIN_"));
    return rules.every((rule) => rule.holds(config as never));
  };

  test("plugins are switched off by the runner alone, and what they stored stays in reach", () => {
    expect(startsWithout()).toBe(true);
    expect(startsWithout("RUNNER_URL")).toBe(true);
    expect(startsWithout(...PLUGINS)).toBe(true);
  });

  test("plugins' values go to the member's own server only with Valkey, which counts the writes", () => {
    const rules = backendConfig.rules.filter((rule) => rule.key === "PLUGIN_VALUES");
    const starts = (config: object) => rules.every((rule) => rule.holds(config as never));
    expect(starts({ PLUGIN_VALUES: "bucket" })).toBe(true);
    expect(starts({ PLUGIN_VALUES: "space", VALKEY_URL: "redis://valkey" })).toBe(true);
    expect(starts({ PLUGIN_VALUES: "space" })).toBe(false);
  });

  test("the runner without the store or its key, half a key and a key without the store are refused", () => {
    expect(startsWithout("STORE_URL")).toBe(false);
    expect(startsWithout("STORE_ACCESS_KEY", "STORE_SECRET_KEY")).toBe(false);
    expect(startsWithout("STORE_SECRET_KEY")).toBe(false);
    expect(startsWithout("RUNNER_URL", "STORE_SECRET_KEY")).toBe(false);
    expect(startsWithout("RUNNER_URL", "DATA_SECRET_KEY")).toBe(false);
    expect(startsWithout("RUNNER_URL", "STORE_URL")).toBe(false);
  });
});
