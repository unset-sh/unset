// Better Auth's tables against Better Auth's own schema generator, on a database the repository's migrations made.
// The columns in migrations 0007 and 0008 are the generator's (`auth generate` with the Kysely adapter is
// `getMigrations(options).compileMigrations()`: better-auth/better-auth@v1.7.25 packages/cli/src/generators/kysely.ts),
// applied by the migrator rather than `auth migrate`, which would run as `backend_auth` and outside the migration lock.
// On top of the generator, the migrations add constraints Better Auth does not; the second half checks they hold,
// for an insert through the adapter Better Auth itself writes with.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { getMigrations } from "better-auth/db/migration";
import { startTestPostgres, type TestPostgres } from "../postgres/test-database.ts";
import { Secret } from "../../shared/config/index.ts";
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
    facts: { recordProfileOwner: async () => undefined },
    log,
  });
});

afterAll(async () => {
  await closeAuth?.();
  await postgres?.stop();
});

describe("Better Auth's tables", () => {
  test("Better Auth's generator has nothing to add after the migrations", async () => {
    const plan = await getMigrations(auth.options, { throwOnUnsafe: false });
    // On failure, this is the SQL `auth generate` would write: commit it as the next migration, as it is, then add
    // this repository's constraints below it.
    const sql = await plan.compileMigrations();
    expect({ sql: sql.trim() === ";" ? "" : sql, problems: plan.schemaProblems, unsafe: plan.unsafeChanges }).toEqual({
      sql: "",
      problems: [],
      unsafe: [],
    });
  });

  test("ids are uuids Postgres makes (0008), and 0007's checks are still there", async () => {
    const ids = await admin(`SELECT table_name, data_type, column_default FROM information_schema.columns
      WHERE table_schema = 'auth' AND column_name = 'id' ORDER BY table_name`);
    expect(ids.split("\n")).toEqual(
      ["account", "session", "user", "verification"].map((t) => `${t}|uuid|gen_random_uuid()`),
    );
    const checks = await admin(`SELECT conrelid::regclass, pg_get_constraintdef(oid) FROM pg_constraint
      WHERE connamespace = 'auth'::regnamespace AND contype = 'c' ORDER BY conrelid, pg_get_constraintdef(oid) COLLATE "C"`);
    expect(checks.split("\n")).toEqual([
      `auth."user"|CHECK ((email ~ '^[0-9a-f]{64}@did\\.invalid$'::text))`,
      `auth.session|CHECK ((("ipAddress" IS NULL) OR ("ipAddress" = ''::text)))`,
      `auth.account|CHECK (("accessToken" IS NULL))`,
      `auth.account|CHECK (("idToken" IS NULL))`,
      `auth.account|CHECK (("providerId" = 'atproto'::text))`,
      `auth.account|CHECK (("refreshToken" IS NULL))`,
      `auth.account|CHECK ((password IS NULL))`,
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
  /** The check constraint Postgres names when it refuses the insert. */
  const refusedBy = async (insert: Promise<unknown>): Promise<string> => {
    try {
      await insert;
    } catch (error) {
      const { code, constraint } = error as { code?: string; constraint?: string };
      return code === "23514" ? (constraint ?? "?") : `not a check violation: ${code}`;
    }
    return "accepted";
  };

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

  test("is refused for an IP address on a session", async () => {
    const { id } = await create("user", user(placeholderEmail("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as never)));
    const session = { userId: id, token: "x", expiresAt: new Date(Date.now() + 60_000), updatedAt: new Date() };
    // Postgres checks a row's constraints before its foreign keys, so the missing token set is not what refuses it.
    expect(await refusedBy(create("session", { ...session, ipAddress: "192.0.2.1", did: DID }))).toBe(
      "session_ipAddress_check",
    );
  });
});
