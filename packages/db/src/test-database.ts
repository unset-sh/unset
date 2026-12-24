// Test support for everything that stores rows in Postgres: real databases on the Postgres the environment names, never
// a mock, migrated as the command migrates them.
// CI gets one from tooling's check (`postgres-image`, PGHOST/PGPORT/PGUSER/PGDATABASE);
// locally, point the same variables at a disposable server you run. No variable set fails the tests instead of
// skipping them, so a missing database can never pass for a green run.
//
// Each test file makes its own databases, owned by `migrator`, and drops them at the end. `migrator` is created with
// CREATEROLE and nothing else.
//
// Roles belong to the whole server, so all test files and runs on one Postgres share them. Each change to a shared role,
// the migrations' own included, takes a turn (`changingRoles`), as Postgres refuses two at once: "tuple concurrently
// updated". Each run gives a role the same password, so none locks another out. A test that needs other passwords makes
// roles of its own (`rolesOfItsOwn`).
import { createHmac, randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQL } from "bun";
import type { Connection } from "@unset-sh/server-kit";
import { CLOSE_RIGHTS, CLOSE_SPARE_DATABASES } from "./public-rights.ts";
import { MIGRATIONS, type MigrateOptions, type MigrateResult, migrate } from "./migrate.ts";
import { createMigrateLogger } from "./migrate-log.ts";

const env = process.env;

/** One connection to `database` as the superuser; the caller closes it. */
export function adminConnection(database: string): SQL {
  if (!env.PGHOST || !env.PGUSER) {
    throw new Error("Postgres tests need PGHOST and PGUSER (and PGPORT, PGPASSWORD if not default) for a superuser.");
  }
  return new SQL({
    adapter: "postgres",
    hostname: env.PGHOST,
    port: Number(env.PGPORT ?? 5432),
    username: env.PGUSER,
    password: env.PGPASSWORD ?? "",
    database,
    max: 1,
    tls: false,
  });
}

/** The advisory lock around changes to the server's roles: "test" in ASCII. Postgres keeps it for each database. */
const ROLES_LOCK = 0x74657374;

/** 24 random bytes as hex: long enough for any password rule, and safe inside a SQL literal. */
export const randomPassword = (): string => randomBytes(24).toString("hex");

export type TestPostgres = {
  readonly host: string;
  readonly port: number;
  readonly migratorPassword: string;
  /** The password every run gives `role`. */
  readonly passwordOf: (role: RuntimeRole) => string;
  /**
   * Does `change`, which alters roles other test files use, while none of them does. It may not wait for another turn:
   * `migrate`, `migratedDatabase` and `connectionAs` each take one.
   */
  readonly changingRoles: <T>(change: () => Promise<T>) => Promise<T>;
  /** New login roles, one for each of `names`, that no other test file knows; `stop` drops them. */
  readonly rolesOfItsOwn: (names: readonly string[]) => Promise<readonly string[]>;
  /** Runs the repository's migrations as `options` say; they alter the shared roles. */
  readonly migrate: (options: MigrateOptions) => Promise<MigrateResult>;
  /** A new database owned by migrator, its advisory locks closed as deployment closes them. */
  readonly createDatabase: () => Promise<string>;
  /** Runs `text` as the superuser in `database`; rows as `a|b` lines joined by newlines, like `psql -At`. */
  readonly sql: (database: string, text: string) => Promise<string>;
  /** A new database with the repository's migrations applied, or those in `dir`, as the migrate image applies them. */
  readonly migratedDatabase: (dir?: string) => Promise<string>;
  /** A new database as an older release left it, whose newest migration was `newest`. */
  readonly olderDatabase: (newest: string) => Promise<string>;
  /** Applies what `database` still lacks of the repository's migrations, as a deployment does. */
  readonly bringUpToDate: (database: string) => Promise<void>;
  /** How a process connects to `database` as its runtime role, whose password is set once per run. */
  readonly connectionAs: (database: string, role: RuntimeRole) => Promise<Connection>;
  readonly empty: (database: string) => Promise<void>;
  readonly stop: () => Promise<void>;
};

const RUNTIME_ROLES = ["backend", "backend_auth", "door", "indexer", "plugin_operator", "deletion_reader"] as const;
export type RuntimeRole = (typeof RUNTIME_ROLES)[number];

/** Connects as the superuser, creates `migrator` when missing, and tracks the databases it makes. */
export async function startTestPostgres(): Promise<TestPostgres> {
  // One database for every run, whatever PGDATABASE says, or their turns would not meet.
  const admin = adminConnection("postgres");
  await admin.unsafe(`SET password_encryption = 'scram-sha-256'`);
  // One at a time in this run as well: the lock is the connection's, which would get it twice.
  let last: Promise<unknown> = Promise.resolve();
  const changingRoles = <T>(change: () => Promise<T>): Promise<T> => {
    const turn = last.then(async () => {
      await admin`SELECT pg_advisory_lock(${ROLES_LOCK})`;
      try {
        return await change();
      } finally {
        await admin`SELECT pg_advisory_unlock(${ROLES_LOCK})`;
      }
    });
    last = turn.then(
      () => undefined,
      () => undefined,
    );
    return turn;
  };
  const [server] = (await admin`SELECT system_identifier::text AS id FROM pg_control_system()`) as { id: string }[];
  const passwordOf = (role: string): string =>
    createHmac("sha256", env.PGPASSWORD ?? "")
      .update(`${server?.id}:${role}`)
      .digest("hex");
  const migratorPassword = passwordOf("migrator");
  await changingRoles(async () => {
    await admin.unsafe(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'migrator') THEN
        CREATE ROLE migrator LOGIN NOSUPERUSER NOCREATEDB CREATEROLE NOREPLICATION NOBYPASSRLS;
      END IF;
    END $$`);
    await admin.unsafe(`ALTER ROLE migrator PASSWORD '${migratorPassword}'`);
    await admin.unsafe(CLOSE_SPARE_DATABASES);
  });
  const databases: string[] = [];
  const sql = async (database: string, text: string): Promise<string> => {
    const client = adminConnection(database);
    try {
      const rows = (await client.unsafe(text).values()) as unknown[][];
      return rows
        .map((row) => row.map((value) => (value === true ? "t" : value === false ? "f" : String(value))).join("|"))
        .join("\n");
    } finally {
      await client.close();
    }
  };
  const host = env.PGHOST ?? "";
  const port = Number(env.PGPORT ?? 5432);
  const createDatabase = async () => {
    const name = `t_${randomBytes(8).toString("hex")}`;
    await admin.unsafe(`CREATE DATABASE ${name} OWNER migrator`);
    databases.push(name);
    // Here and not in the template, which belongs to the server and not to one test run.
    await sql(name, CLOSE_RIGHTS.join("; "));
    return name;
  };
  // The promise, so two pools asked for at once for one role share its password.
  const passwords = new Map<RuntimeRole, Promise<string>>();
  const givePassword = async (role: RuntimeRole): Promise<string> => {
    const password = passwordOf(role);
    await changingRoles(() => admin.unsafe(`ALTER ROLE ${role} PASSWORD '${password}'`));
    return password;
  };
  const connectionAs = async (database: string, role: RuntimeRole): Promise<Connection> => {
    const given = passwords.get(role) ?? givePassword(role);
    passwords.set(role, given);
    return { hostname: host, port, database, username: role, password: await given, tls: false };
  };
  const migrateInTurn = (options: MigrateOptions) =>
    changingRoles(async () => {
      const migrated = await migrate(options);
      // The limits are one deployment's. Here every test file beside this one signs in with the same roles.
      // Migrations in another `dir` can stop before the one that makes a role.
      if (migrated.ok) {
        const made = (await admin`SELECT rolname FROM pg_roles WHERE rolname IN ${admin(RUNTIME_ROLES)}`) as {
          rolname: string;
        }[];
        for (const { rolname } of made) await admin.unsafe(`ALTER ROLE ${rolname} CONNECTION LIMIT -1`);
      }
      return migrated;
    });
  const ownRoles: string[] = [];
  const rolesOfItsOwn = async (names: readonly string[]) => {
    const suffix = randomBytes(8).toString("hex");
    const own = names.map((name) => `t_${suffix}_${name}`);
    // As migrator, which may set the password only of a role it made.
    for (const role of own) {
      await admin.unsafe(`BEGIN; SET LOCAL ROLE migrator; CREATE ROLE ${role} LOGIN; COMMIT`);
      ownRoles.push(role);
    }
    return own;
  };
  const silent = createMigrateLogger({
    service: "migrate",
    commit: "0".repeat(40),
    env: "test",
    write: () => undefined,
  });
  const applyMigrations = async (database: string, dir: string): Promise<void> => {
    const connection = {
      hostname: host,
      port,
      database,
      username: "migrator",
      password: migratorPassword,
      tls: false as const,
    };
    const result = await migrateInTurn({ connection, ...MIGRATIONS, dir, log: silent, retryDelaysMs: [] });
    if (!result.ok) throw new Error(`test migrations failed: ${result.reason}`);
  };
  const migratedDatabase = async (dir = MIGRATIONS.dir): Promise<string> => {
    const database = await createDatabase();
    await applyMigrations(database, dir);
    return database;
  };
  return {
    host,
    port,
    migratorPassword,
    passwordOf,
    changingRoles,
    rolesOfItsOwn,
    migrate: migrateInTurn,
    createDatabase,
    sql,
    migratedDatabase,
    olderDatabase: async (newest) => {
      const dir = mkdtempSync(join(tmpdir(), "unset-older-release-"));
      try {
        cpSync(MIGRATIONS.dir, dir, { recursive: true });
        const names = readdirSync(dir).filter((name) => /^\d{14}_/.test(name));
        if (!names.includes(newest)) throw new Error(`no migration is named ${newest}`);
        for (const name of names) if (name > newest) rmSync(join(dir, name), { recursive: true });
        return await migratedDatabase(dir);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    bringUpToDate: (database) => applyMigrations(database, MIGRATIONS.dir),
    connectionAs,
    empty: async (database) => {
      const tables = await sql(
        database,
        `SELECT format('%I.%I', schemaname, tablename) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema', 'drizzle')`,
      );
      if (tables === "") return;
      await sql(database, `TRUNCATE ${tables.split("\n").join(", ")} RESTART IDENTITY CASCADE`);
    },
    stop: async () => {
      for (const name of databases) await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      for (const role of ownRoles) await admin.unsafe(`DROP ROLE ${role}`);
      await admin.close();
    },
  };
}
