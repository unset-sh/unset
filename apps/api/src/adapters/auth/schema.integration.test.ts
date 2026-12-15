// Better Auth's tables after the repository's migrations: the constraints migrations 0006 and 0007 add on top of what
// Better Auth generates (`bun run auth:check` checks the generated part), and that they refuse an insert through the
// adapter Better Auth itself writes with.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { startTestPostgres, type TestPostgres } from "../postgres/test-database.ts";
import { Secret } from "@unset-sh/server-kit";
import { createLogger } from "../../shared/log/index.ts";
import type { Grant } from "../atproto/oauth/grant.ts";
import { placeholderEmail } from "./atproto-plugin.ts";
import { createAuth, createAuthDatabase } from "./index.ts";

const log = createLogger({ service: "backend", commit: "0".repeat(40), env: "test", write: () => undefined });
const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";

let postgres: TestPostgres;
let database: string;
let auth: ReturnType<typeof createAuth>;
let closeAuth: () => Promise<void>;
const admin = (sql: string) => postgres.sql(database, sql);

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  const authDatabase = createAuthDatabase({
    connection: await postgres.connectionAs(database, "backend_auth"),
    max: 2,
    connectTimeoutS: 5,
    log,
  });
  closeAuth = authDatabase.close;
  // No request reaches the plugin here; only the options and the adapter are used.
  auth = createAuth({
    database: authDatabase,
    secret: new Secret("s".repeat(48)),
    webOrigin: "https://web.test",
    grant: {} as Grant,
    facts: { recordProfileOwner: async () => undefined, recordAccountOwner: async () => undefined },
    erase: async () => undefined,
    returned: async () => undefined,
    clientMetadataFetch: async () => new Response(null, { status: 404 }),
    log,
  });
});

afterAll(async () => {
  await closeAuth?.();
  await postgres?.stop();
});

describe("Better Auth's tables", () => {
  test("ids are uuids Postgres makes (0007), and the checks 0006 and 0008 add are there", async () => {
    const ids = await admin(`SELECT table_name, data_type, column_default FROM information_schema.columns
      WHERE table_schema = 'auth' AND column_name = 'id' ORDER BY table_name`);
    expect(ids.split("\n")).toEqual(
      [
        "account",
        "jwks",
        "oauthAccessToken",
        "oauthClient",
        "oauthClientAssertion",
        "oauthClientResource",
        "oauthConsent",
        "oauthRefreshToken",
        "oauthResource",
        "passkey",
        "session",
        "twoFactor",
        "user",
        "verification",
      ].map((t) => `${t}|uuid|gen_random_uuid()`),
    );
    const checks = await admin(`SELECT conrelid::regclass, pg_get_constraintdef(oid) FROM pg_constraint
      WHERE connamespace = 'auth'::regnamespace AND contype = 'c' ORDER BY conrelid, pg_get_constraintdef(oid) COLLATE "C"`);
    expect(checks.split("\n")).toEqual([
      `auth."user"|CHECK (((char_length("securityEmail") >= 3) AND (char_length("securityEmail") <= 254)))`,
      `auth."user"|CHECK ((email ~ '^[0-9a-f]{64}@did\\.invalid$'::text))`,
      `auth.session|CHECK ((("ipAddress" IS NULL) OR ("ipAddress" = ''::text) OR (char_length("ipAddress") <= 39)))`,
      `auth.account|CHECK (("accessToken" IS NULL))`,
      `auth.account|CHECK (("idToken" IS NULL))`,
      `auth.account|CHECK (("providerId" = 'atproto'::text))`,
      `auth.account|CHECK (("refreshToken" IS NULL))`,
      `auth.account|CHECK ((password IS NULL))`,
      `auth.passkey|CHECK (("deviceType" = ANY (ARRAY['singleDevice'::text, 'multiDevice'::text])))`,
      `auth.passkey|CHECK ((counter >= 0))`,
    ]);
  });
});

describe("an insert through Better Auth's adapter", () => {
  const user = (email: string) => ({
    name: "",
    email,
    emailVerified: false,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const account = (userId: string, extra: Record<string, unknown>) => ({
    accountId: DID,
    providerId: "atproto",
    userId,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...extra,
  });
  const create = async (model: string, data: Record<string, unknown>) => {
    const { adapter } = await auth.$context;
    return adapter.create<Record<string, unknown>, { id: string }>({ model, data });
  };

  test("round_trips_uuid_dates_and_booleans_and_counts_changed_rows", async () => {
    const { adapter } = await auth.$context;
    const createdAt = new Date("2026-01-02T03:04:05.678Z");
    const { id } = await create("user", {
      ...user(placeholderEmail("did:plc:adapter-roundtrip" as never)),
      createdAt,
      updatedAt: createdAt,
    });
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    const where = [{ field: "id", value: id }];
    const found = await adapter.findOne<{ id: string; createdAt: Date; updatedAt: Date; emailVerified: boolean }>({
      model: "user",
      where,
    });
    expect(found).toMatchObject({ id, createdAt, updatedAt: createdAt, emailVerified: false });
    expect(found?.createdAt).toBeInstanceOf(Date);
    expect(await adapter.updateMany({ model: "user", where, update: { emailVerified: true } })).toBe(1);
    expect(await adapter.findOne({ model: "user", where })).toMatchObject({ emailVerified: true });
    expect(await adapter.deleteMany({ model: "user", where })).toBe(1);
    expect(await adapter.findOne({ model: "user", where })).toBeNull();
  });

  /** The check constraint Postgres names when it refuses the insert. */
  const refusedBy = async (insert: Promise<unknown>): Promise<string> => {
    try {
      await insert;
    } catch (error) {
      // Drizzle wraps the driver's error (`DrizzleQueryError`, `cause`); pg's carries the names.
      const driver = (error as { cause?: unknown }).cause ?? error;
      const { code, constraint } = driver as { code?: string; constraint?: string };
      return code === "23514" ? (constraint ?? "?") : `not a check violation: ${code}`;
    }
    return "accepted";
  };

  test("is refused for a passkey whose credential another passkey has", async () => {
    const { id } = await create("user", user(placeholderEmail("did:plc:passkeys" as never)));
    const passkey = {
      userId: id,
      publicKey: "AQID",
      credentialID: "credential-1",
      counter: 0,
      deviceType: "multiDevice",
      backedUp: true,
      createdAt: new Date(),
    };
    await create("passkey", passkey);
    let code: string | undefined;
    try {
      await create("passkey", passkey);
    } catch (error) {
      code = ((error as { cause?: { code?: string } }).cause as { code?: string } | undefined)?.code;
    }
    expect(code).toBe("23505");
  });

  test("is refused for a real email address", async () => {
    expect(await refusedBy(create("user", user("alice@example.com")))).toBe("user_email_check");
  });

  test("is refused for another provider, a token or a password", async () => {
    const { id } = await create("user", user(placeholderEmail(DID as never)));
    const refusals: string[] = [];
    for (const extra of [
      { providerId: "github" },
      { accessToken: "t" },
      { refreshToken: "t" },
      { idToken: "t" },
      { password: "p" },
    ]) {
      refusals.push(await refusedBy(create("account", account(id, extra))));
    }
    expect(refusals).toEqual([
      "account_providerId_check",
      "account_accessToken_check",
      "account_refreshToken_check",
      "account_idToken_check",
      "account_password_check",
    ]);
    expect(await admin(`SELECT count(*) FROM auth.account`)).toBe("0");
  });

  test("is refused for a session address longer than an IP address", async () => {
    const { id } = await create("user", user(placeholderEmail("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as never)));
    const session = { userId: id, token: "x", expiresAt: new Date(Date.now() + 60_000), updatedAt: new Date() };
    // Postgres checks a row's constraints before its foreign keys, so the missing token set is not what refuses it.
    expect(await refusedBy(create("session", { ...session, ipAddress: "1".repeat(40), did: DID }))).toBe(
      "session_ipAddress_check",
    );
  });
});

describe("the session time zone", () => {
  test("stays UTC when the database says otherwise, so a timestamptz decodes to the instant stored", async () => {
    const tokyo = await postgres.migratedDatabase();
    await postgres.sql(tokyo, `ALTER DATABASE ${tokyo} SET timezone = 'Asia/Tokyo'`);
    // The control: the superuser has no role setting, so it follows the database and the setting is really in effect.
    expect(await postgres.sql(tokyo, `SELECT current_setting('timezone')`)).toBe("Asia/Tokyo");
    const other = createAuthDatabase({
      connection: await postgres.connectionAs(tokyo, "backend_auth"),
      max: 1,
      connectTimeoutS: 5,
      log,
    });
    try {
      const result = await other.db.$client.query(`SELECT current_setting('timezone') AS zone,
        TIMESTAMPTZ '2026-11-30 12:00:00+00' AS at`);
      const [row] = result.rows as { zone: string; at: Date }[];
      expect(row?.zone).toBe("UTC");
      expect(row?.at.toISOString()).toBe("2026-11-30T12:00:00.000Z");
    } finally {
      await other.close();
    }
  });
});
