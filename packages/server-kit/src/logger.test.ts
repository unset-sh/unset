import { describe, expect, test } from "bun:test";
import { defineLogger, type LogFields, methodField } from "./index.ts";

/** An app's catalogued error, as the logger sees one. */
class AppError extends Error {
  constructor(
    readonly code: string,
    options: { cause?: unknown } = {},
  ) {
    super(code, options);
    this.name = "AppError";
  }
}

const createLogger = defineLogger(
  [
    "http.request",
    "http.deadline",
    "http.late_result",
    "http.listen_failed",
    "http.drain",
    "migrate.database_ahead",
    "migrate.failed",
    "migrate.done",
    "lock.hold_exceeded",
    "lock.lost",
  ],
  (error) => (error instanceof AppError ? error.code : "internal.error"),
);

/** A logger writing into an array, with a fixed clock. */
function capture(env: "dev" | "test" | "prod" = "test", routeIds?: ReadonlySet<string>) {
  const lines: string[] = [];
  const log = createLogger({
    service: "http",
    commit: "a".repeat(40),
    env,
    ...(routeIds === undefined ? {} : { routeIds }),
    write: (line) => lines.push(line),
    now: () => new Date("2026-10-04T00:00:00Z"),
  });
  const records = (): Record<string, unknown>[] => lines.map((l) => JSON.parse(l) as Record<string, unknown>);
  return { log, lines, records };
}

describe("logger", () => {
  test("logger_line_shape", () => {
    const { log, lines, records } = capture();
    log.info("config.unknown_keys", { count: 2 });
    expect(lines).toHaveLength(1);
    expect(lines[0]?.endsWith("\n")).toBe(true);
    expect(records()).toEqual([
      {
        ts: "2026-10-04T00:00:00.000Z",
        level: "info",
        svc: "http",
        commit: "a".repeat(40),
        event: "config.unknown_keys",
        count: 2,
      },
    ]);
  });

  test("logger_drops_unlisted", () => {
    const { log, records } = capture();
    log.warn("config.unknown_keys", { ip: "192.0.2.1", ua: "Mozilla/5.0", path: "/@alice" } as unknown as LogFields);
    const [record] = records();
    expect(record).not.toHaveProperty("ip");
    expect(record).not.toHaveProperty("ua");
    expect(record).not.toHaveProperty("path");
    expect(record?.dropped).toBe(3);
  });

  test("logger_drops_non_primitive_values", () => {
    const { log, records } = capture();
    log.info("config.unknown_keys", { reason: { nested: "192.0.2.1" } } as unknown as LogFields);
    expect(records()[0]).toMatchObject({ dropped: 1 });
    expect(records()[0]).not.toHaveProperty("reason");
  });

  test("logger_one_line", () => {
    const { log, lines } = capture();
    log.error("error", { reason: "line one\nline two" });
    expect(lines[0]?.trimEnd().includes("\n")).toBe(false);
  });

  test("logger_route_template_only", () => {
    const { log, records } = capture();
    log.info("config.unknown_keys", { route: "/@:handle" });
    log.info("config.unknown_keys", { route: "/search?q=alice" });
    expect(records().map((r) => r.route)).toEqual(["/@:handle", "[route]"]);
  });

  test("logger_route_template_names_a_file", () => {
    // A literal may name a .json or .txt file, and logs as itself; nothing wider does.
    const { log, records } = capture();
    for (const route of ["/oauth-client-metadata.json", "/oauth/jwks.json", "/alice.example", "/:file.json"]) {
      log.info("config.unknown_keys", { route });
    }
    expect(records().map((r) => r.route)).toEqual([
      "/oauth-client-metadata.json",
      "/oauth/jwks.json",
      "[route]",
      "[route]",
    ]);
  });

  test("logger_route_template_names_an_xrpc_method", () => {
    const { log, records } = capture();
    for (const route of [
      "/xrpc/com.atproto.space.confirmRegistration",
      "/xrpc/alice.example",
      "/xrpc/com.atproto.space.confirmRegistration/extra",
      "/alice.bsky.social",
    ]) {
      log.info("config.unknown_keys", { route });
    }
    expect(records().map((r) => r.route)).toEqual([
      "/xrpc/com.atproto.space.confirmRegistration",
      "[route]",
      "[route]",
      "[route]",
    ]);
  });

  test("logger_accepts_trusted_group_and_parameter_ids_but_not_resolved_paths", () => {
    const routes = ["/(app)/settings/profile", "/(public)/@[handle]", "/[[lang]]/articles/[slug]", "/files/[...path]"];
    const { log, records } = capture("test", new Set(routes));
    for (const route of routes) {
      log.info("http.request", { route });
      log.warn("http.deadline", { route });
      log.warn("http.late_result", { route });
    }
    const rawPaths = [
      "/settings/profile",
      "/@alice.example.com",
      "/en/articles/my-draft",
      "/files/private-notes",
      "/users/alice",
      "/profile/did:plc:abc",
      "/u/10.0.0.1",
      `/reset/${"a1".repeat(20)}`,
      "/login?token=secret",
    ];
    for (const route of rawPaths) log.info("http.request", { route });
    expect(records().map((record) => record.route)).toEqual([
      ...routes.flatMap((route) => [route, route, route]),
      ...rawPaths.map(() => "[route]"),
    ]);
  });

  test("logger_keeps_fixed_fallback_ids_before_trusted_routes_are_loaded", () => {
    const routeIds = new Set<string>();
    const { log, records } = capture("test", routeIds);
    for (const route of ["/unlisted", "/unmatched", "/unrouted"]) log.info("http.request", { route });
    log.info("http.request", { route: "/(app)/settings/profile" });
    routeIds.add("/(app)/settings/profile");
    log.info("http.request", { route: "/(app)/settings/profile" });
    expect(records().map((record) => record.route)).toEqual([
      "/unlisted",
      "/unmatched",
      "/unrouted",
      "[route]",
      "/(app)/settings/profile",
    ]);
  });

  test("logger_unknown_event", () => {
    const { log, records } = capture();
    log.info("user.did:plc:abcdefghijklmnopqrstuvwx logged in" as never);
    const [record] = records();
    expect(record?.event).toBe("log.unknown_event");
    expect(Array.from(String(record?.kind)).length).toBeLessThanOrEqual(40);
    expect(String(record?.kind)).not.toContain("did:plc");
  });

  test("logger_unknown_event", () => {
    const { log, records } = capture();
    log.info("user.did:plc:abcdefghijklmnopqrstuvwx logged in" as never);
    const [record] = records();
    expect(record?.event).toBe("log.unknown_event");
    expect(Array.from(String(record?.kind)).length).toBeLessThanOrEqual(40);
    expect(String(record?.kind)).not.toContain("did:plc");
  });

  test("logger_http_kit_events", () => {
    // The server kit logs these; each must keep its own name rather than read as log.unknown_event.
    const { log, records } = capture();
    const events = ["http.request", "http.deadline", "http.listen_failed", "http.drain"] as const;
    for (const event of events) log.info(event, { route: "/@:handle", method: "GET", status: 200, ms: 3 });
    expect(records().map((r) => r.event)).toEqual([...events]);
  });

  test("logger_migrate_events", () => {
    // The migration runner logs these: versions and a SQLSTATE, never a Postgres message.
    const { log, records } = capture();
    log.warn("migrate.database_ahead", { count: 1, version: 3 });
    log.error("migrate.failed", { version: 2, sqlstate: "42P01" });
    log.info("migrate.done", { count: 2 });
    expect(records().map((r) => [r.event, r.version, r.sqlstate, r.count])).toEqual([
      ["migrate.database_ahead", 3, undefined, 1],
      ["migrate.failed", 2, "42P01", undefined],
      ["migrate.done", undefined, undefined, 2],
    ]);
  });

  test("logger_lock_events", () => {
    // Logs the lock's namespace as `kind`, never its key; a DID in `kind` is replaced.
    const { log, records } = capture();
    log.warn("lock.hold_exceeded", { kind: "oauth", ms: 30000 });
    log.warn("lock.lost", { kind: "oauth" });
    log.warn("lock.lost", { kind: "did:plc:abc" });
    expect(records().map((r) => [r.event, r.kind, r.ms])).toEqual([
      ["lock.hold_exceeded", "oauth", 30000],
      ["lock.lost", "oauth", undefined],
      ["lock.lost", "[kind]", undefined],
    ]);
  });

  test("logger_sqlstate_is_a_code_only", () => {
    // A message or anything else in the sqlstate field is replaced, so error text cannot leak through it.
    const { log, records } = capture();
    for (const sqlstate of ['relation "users" does not exist', "42p01", "42P0", "42P011", "did:plc:abc"]) {
      log.error("migrate.failed", { version: 2, sqlstate });
    }
    expect(records().map((r) => r.sqlstate)).toEqual(Array(5).fill("[sqlstate]"));
  });

  test("logger_steps_are_named_durations_only", () => {
    const { log, records } = capture();
    log.info("migrate.failed", { steps: "limit-route=1,session=42,bell=130" });
    for (const steps of ["session=did:plc:abc", "Session=1", "session=1;bell=2", "session=1234567", "a=1,"]) {
      log.info("migrate.failed", { steps });
    }
    expect(records().map((r) => r.steps)).toEqual([
      "limit-route=1,session=42,bell=130",
      ...Array<string>(5).fill("[steps]"),
    ]);
  });

  test("logger_version_is_a_non_negative_integer", () => {
    // Anything but a non-negative safe integer is dropped, not coerced.
    const { log, records } = capture();
    for (const version of [-1, 1.5, Number.NaN, 2 ** 53, "2"]) {
      log.error("migrate.failed", { version } as unknown as LogFields);
    }
    log.error("migrate.failed", { version: 0 });
    expect(records().map((r) => [r.version, r.dropped])).toEqual([
      ...Array<unknown[]>(5).fill([undefined, 1]),
      [0, undefined],
    ]);
  });

  test("logger_migrate_failure_keeps_no_row_values", () => {
    // A failing statement's driver error echoes row values in message, detail, hint, where and constraint. Logged
    // the way the runner logs it (version, SQLSTATE, then logError), none of that text reaches the line.
    const did = "did:plc:eeeeeeeeeeeeeeeeeeeeeeee";
    const handle = "alice.example.com";
    const failure = Object.assign(new Error(`duplicate key value violates unique constraint "accounts_${handle}"`), {
      code: "23505",
      detail: `Key (did, handle)=(${did}, ${handle}) already exists.`,
      hint: `Remove ${handle} first.`,
      where: `SQL statement "INSERT INTO accounts VALUES ('${did}')"`,
      constraint: `accounts_${handle}`,
    });
    const { log, lines } = capture("prod");
    log.error("migrate.failed", { version: 2, sqlstate: failure.code });
    log.error("migrate.failed", { version: 2, sqlstate: failure.detail });
    log.logError(failure);
    const text = lines.join("");
    expect(text).toContain('"sqlstate":"23505"');
    expect(text).not.toContain(did);
    expect(text).not.toContain(handle);
    expect(text).not.toContain("eeeeee");
  });

  test("unknown_event_kind_placeholder", () => {
    const { log, records } = capture();
    log.info("user.alice.example.com signed in" as never, { kind: "TypeError" });
    expect(records()[0]).toMatchObject({ event: "log.unknown_event", kind: "[event]" });
  });

  test("word_fields_refuse_identifiers", () => {
    const identifiers = [
      "a.example.com",
      "did:plc:eeeeeeeeeeeeeeeeeeeeeeee",
      "alice@example.com",
      "203.0.113.7",
      "2001:db8::1",
      "https://example.com/a?b=c",
    ];
    for (const field of ["reason", "phase", "job", "kind", "key"] as const) {
      const { log, records } = capture();
      for (const value of identifiers) log.info("config.unknown_keys", { [field]: value });
      expect(records().map((r) => r[field])).toEqual(identifiers.map(() => `[${field}]`));
    }
    const { log, records } = capture();
    log.info("config.invalid", { key: "pg_host", reason: "Invalid", phase: "a".repeat(33) });
    expect(records()[0]).toMatchObject({ key: "[key]", reason: "[reason]", phase: "[phase]" });
  });

  test("word_fields_keep_words", () => {
    // Values the apps log in these fields, the migration runner's reasons among them.
    const words: Record<"reason" | "phase" | "job" | "kind" | "key", string[]> = {
      reason: [
        ...["sfs_cross_site", "sfs_same_site", "origin_mismatch", "origin_null", "referer_mismatch", "no_signal"],
        ...["error", "missing", "invalid", "unreadable", "forbidden_in_env"],
        ...["bad_file_name", "duplicate_version", "gap", "no_phase_header", "connect_failed", "not_migrator"],
        ...["lock_timeout", "checksum_mismatch", "sql_error", "sql_error_partial", "lint_drop", "lint_index_comment"],
        "lint_index_query_file",
      ],
      phase: ["start", "done", "timeout", "expand", "contract"],
      job: ["retention-sweep", "erase_storage"],
      kind: ["listen", "TypeError", "Error", "AppError", "AggregateError", "string", "undefined"],
      key: ["PG_HOST", "UNSET_COMMIT", "NETGUARD_INTERNAL_HOSTS", "LISTEN_PORT"],
    };
    for (const [field, values] of Object.entries(words)) {
      const { log, records } = capture();
      for (const value of values) log.info("config.unknown_keys", { [field]: value });
      expect(records().map((r) => r[field])).toEqual(values);
    }
  });

  test("role_and_right_keep_only_their_shape", () => {
    const { log, records } = capture("prod");
    log.info("config.unknown_keys", { role: "backend_auth", right: "pg_advisory_xact_lock(integer, integer)" });
    log.info("config.unknown_keys", { role: "door", right: "connect(template1)" });
    log.info("config.unknown_keys", { role: "did:plc:eeeeeeeeeeeeeeeeeeeeeeee", right: "alice.example.com" });
    log.info("config.unknown_keys", { role: "alice.example.com", right: "SELECT * FROM a WHERE b = 'c'" });
    log.info("config.unknown_keys", { role: "203.0.113.7", right: "f('did:plc:eeeeeeeeeeeeeeeeeeeeeeee')" });
    expect(records().map(({ role, right }) => [role, right])).toEqual([
      ["backend_auth", "pg_advisory_xact_lock(integer, integer)"],
      ["door", "connect(template1)"],
      ["[role]", "[right]"],
      ["[role]", "[right]"],
      ["[role]", "[right]"],
    ]);
  });

  test("column_and_kid_keep_only_their_shape", () => {
    const { log, records } = capture();
    log.info("config.unknown_keys", { column: "app.oauth_session.sealed", kid: "k2026" });
    log.info("config.unknown_keys", { column: "app.oauth_session", kid: "K1" });
    log.info("config.unknown_keys", { column: "did:plc:eeeeeeeeeeeeeeeeeeeeeeee", kid: "a".repeat(17) });
    log.info("config.unknown_keys", { column: "https://example.com/a?b=c", kid: "203.0.113.7" });
    log.info("config.unknown_keys", { column: "alice@example.com", kid: "s1.k1" });
    expect(records().map(({ column, kid }) => [column, kid])).toEqual([
      ["app.oauth_session.sealed", "k2026"],
      ["[column]", "[kid]"],
      ["[column]", "[kid]"],
      ["[column]", "[kid]"],
      ["[column]", "[kid]"],
    ]);
  });

  test("logger_no_stack_message_in_prod", () => {
    const { log, lines } = capture("prod");
    log.logError(new Error("secret value"));
    expect(lines.join("")).not.toContain("secret value");
    expect(lines.join("")).not.toContain("stack");
    const dev = capture("dev");
    dev.log.logError(new AppError("http.bad_request", { cause: new Error("secret value") }));
    const [record] = dev.records();
    expect(record).toMatchObject({ event: "error", code: "http.bad_request", kind: "AppError" });
    expect(String(record?.stack)).toMatch(/logger\.test\.ts:\d+/);
    expect(dev.lines.join("")).not.toContain("secret value");
  });

  test("logger_survives_epipe", () => {
    const log = createLogger({
      service: "http",
      commit: "a".repeat(40),
      env: "prod",
      write: () => {
        throw Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
      },
    });
    expect(() => log.info("config.unknown_keys")).not.toThrow();
  });
});

test("a_request_method_is_logged_when_it_is_a_standard_one_as_written_and_left_out_otherwise", () => {
  for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
    expect(methodField(method)).toEqual({ method } as LogFields);
  for (const method of ["get", "TRACE", "CONNECT", "ada.example.com", "", undefined])
    expect(methodField(method)).toEqual({});
});
