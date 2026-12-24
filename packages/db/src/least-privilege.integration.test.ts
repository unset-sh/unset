// Who may change the schema: only `migrator`. Each runtime role connects as its process does and is refused, by the
// command and by Postgres itself. Who may touch the leases of running work: only `backend`, within what a lease needs.
// And what no process may take back: that a member deleted their account.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { SQL } from "bun";
import { LOCK_FUNCTIONS, LOCK_RIGHTS, SPARE_DATABASES } from "./public-rights.ts";
import { MIGRATIONS, MIGRATE_LOCK_ID, migrate } from "./migrate.ts";
import { createMigrateLogger } from "./migrate-log.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

let postgres: TestPostgres;
let database: string;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
});
afterAll(() => postgres.stop());

const ROLES = ["backend", "backend_auth", "door", "indexer", "plugin_operator", "deletion_reader"] as const;
const LEDGER = "drizzle.__drizzle_migrations";
const CHANGES = [
  ["creates a schema", "CREATE SCHEMA intruder"],
  ["creates a table", "CREATE TABLE app.intruder (id int)"],
  ["alters a table", "ALTER TABLE app.erased_member ADD COLUMN intruder int"],
  ["drops a table", "DROP TABLE app.erased_member"],
  ["records a migration", `INSERT INTO ${LEDGER} (hash, created_at) VALUES ('x', 1)`],
  ["rewrites a recorded migration", `UPDATE ${LEDGER} SET hash = 'x'`],
  ["forgets a migration", `DELETE FROM ${LEDGER}`],
  ["becomes migrator", "SET ROLE migrator"],
] as const;

/** What Postgres says to `statement` as `role`: `allowed`, or the SQLSTATE it refused with. */
async function answerTo(role: (typeof ROLES)[number], statement: string, where = database): Promise<unknown> {
  const client = new SQL({ adapter: "postgres", ...(await postgres.connectionAs(where, role)), max: 1 });
  try {
    return await client.unsafe(statement).then(
      () => "allowed",
      (error: unknown) => (error as { errno?: unknown }).errno,
    );
  } finally {
    await client.close();
  }
}

describe.each(ROLES)("%s", (role) => {
  test("is refused by the migration command", async () => {
    const log = createMigrateLogger({
      service: "migrate",
      commit: "0".repeat(40),
      env: "test",
      write: () => undefined,
    });
    const connection = await postgres.connectionAs(database, role);
    expect(await migrate({ connection, ...MIGRATIONS, log, retryDelaysMs: [] })).toMatchObject({
      ok: false,
      exit: 1,
      reason: "not_migrator",
    });
  });

  test.each(CHANGES)("is refused by Postgres when it %s", async (_what, statement) => {
    expect(await answerTo(role, statement)).toBe("42501");
  });
});

describe("advisory locks", () => {
  /** `SELECT <function>(…)` with a key no other test takes. */
  const taking = (lock: string) => `SELECT ${lock.replace("integer, integer", "1, 1").replace("bigint", "1")}`;

  test("are taken with sixteen functions, as Postgres lists them", async () => {
    const listed = await postgres.sql(
      database,
      `SELECT proname || '(' || pg_get_function_identity_arguments(oid) || ')' FROM pg_proc
        WHERE proname ~ 'advisory.*lock' AND proname !~ 'unlock' ORDER BY 1`,
    );
    expect(listed.split("\n").toSorted()).toEqual([...LOCK_FUNCTIONS].toSorted());
  });

  test.each(ROLES)("%s takes them only with the functions its work uses", async (role) => {
    const allowed: string[] = [];
    for (const lock of LOCK_FUNCTIONS) {
      const answer = await answerTo(role, taking(lock));
      if (answer === "allowed") allowed.push(lock);
      else expect([lock, answer]).toEqual([lock, "42501"]);
    }
    expect(allowed.toSorted()).toEqual([...(LOCK_RIGHTS[role] ?? [])].toSorted());
  });

  test.each(ROLES)("%s holds none past its transaction, so it cannot stop the migrations", async (role) => {
    expect(await answerTo(role, `SELECT pg_advisory_lock(${MIGRATE_LOCK_ID})`)).toBe("42501");
    expect(await answerTo(role, `SELECT pg_try_advisory_lock(${MIGRATE_LOCK_ID})`)).toBe("42501");
  });

  test.each(ROLES)("%s cannot sign in to a database of the server's own and take them there", async (role) => {
    for (const spare of SPARE_DATABASES) expect(await answerTo(role, "SELECT 1", spare)).toBe("42501");
  });

  test.each(["migrator", ...ROLES])("an idle session of %s ends by itself", async (role) => {
    const settings = await postgres.sql(database, `SELECT unnest(rolconfig) FROM pg_roles WHERE rolname = '${role}'`);
    expect(settings.split("\n")).toContain("idle_session_timeout=10min");
  });
});

describe("the leases of running work", () => {
  const HOLDER = "'00000000-0000-4000-8000-000000000000'";
  const USES = [
    ["reads", "SELECT holder, generation, expires_at FROM app.work_lease"],
    [
      "takes",
      `INSERT INTO app.work_lease (namespace, key, holder, expires_at) VALUES (1, 'k', ${HOLDER}, now())
       ON CONFLICT (namespace, key) DO UPDATE SET holder = EXCLUDED.holder, generation = DEFAULT, expires_at = now()`,
    ],
    ["renews", "UPDATE app.work_lease SET expires_at = now() WHERE key = 'k'"],
    ["clears", "DELETE FROM app.work_lease WHERE key = 'k'"],
  ] as const;

  test.each(USES)("backend %s them", async (_what, statement) => {
    expect(await answerTo("backend", statement)).toBe("allowed");
  });

  test.each(ROLES.filter((role) => role !== "backend").flatMap((role) => USES.map((use) => [role, ...use] as const)))(
    "%s never %s them",
    async (role, _what, statement) => {
      expect(await answerTo(role, statement)).toBe("42501");
    },
  );

  test.each([
    ["gives a lease to other work", "UPDATE app.work_lease SET key = 'other'", "42501"],
    ["empties the table", "TRUNCATE app.work_lease", "42501"],
    ["turns the generations back", "SELECT setval('app.work_lease_generation_seq', 1)", "42501"],
    ["chooses a generation", "UPDATE app.work_lease SET generation = 1", "428C9"],
  ])("backend never %s", async (_what, statement, refusal) => {
    expect(await answerTo("backend", statement)).toBe(refusal);
  });
});

describe("the hashes of pictures", () => {
  const FILE = "decode(repeat('00', 32), 'hex')";
  const USES = [
    ["reads", "SELECT file, pdqs, seen_on FROM app.picture_hash"],
    ["adds", `INSERT INTO app.picture_hash (file, pdqs) VALUES (${FILE}, '[{}]')`],
    ["dates", "UPDATE app.picture_hash SET seen_on = CURRENT_DATE"],
    ["clears", "DELETE FROM app.picture_hash"],
  ] as const;

  test.each(USES)("backend %s them", async (_what, statement) => {
    expect(await answerTo("backend", statement)).toBe("allowed");
  });

  test.each(ROLES.filter((role) => role !== "backend").flatMap((role) => USES.map((use) => [role, ...use] as const)))(
    "%s never %s them",
    async (role, _what, statement) => {
      expect(await answerTo(role, statement)).toBe("42501");
    },
  );

  test("backend never changes one", async () => {
    expect(await answerTo("backend", "UPDATE app.picture_hash SET pdqs = '[]'")).toBe("42501");
  });
});

describe("a known-abuse match that is still to be reported", () => {
  const USES = [
    ["reads", "SELECT id, created_at, unreported, report_next_at, report_tries FROM evidence.package"],
    ["puts off", "UPDATE evidence.package SET report_next_at = now(), report_tries = report_tries + 1"],
    ["ends", "UPDATE evidence.package SET unreported = NULL"],
  ] as const;

  test.each(USES)("backend %s it", async (_what, statement) => {
    expect(await answerTo("backend", statement)).toBe("allowed");
  });

  test.each(ROLES.filter((role) => role !== "backend").flatMap((role) => USES.map((use) => [role, ...use] as const)))(
    "%s never %s it",
    async (role, _what, statement) => {
      expect(await answerTo(role, statement)).toBe("42501");
    },
  );

  test.each([
    ["reads the evidence", "SELECT sealed FROM evidence.package"],
    ["reads its manifest", "SELECT manifest FROM evidence.package"],
    ["changes the evidence", "UPDATE evidence.package SET sealed = sealed"],
    ["changes how long it is kept", "UPDATE evidence.package SET notified_at = NULL, held_until = NULL"],
    ["deletes it", "DELETE FROM evidence.package"],
  ])("backend never %s", async (_what, statement) => {
    expect(await answerTo("backend", statement)).toBe("42501");
  });
});

describe.each([
  ["that a member deleted their account", "DELETE FROM app.erased_member", []],
  ["what the index knows of an account", "DELETE FROM appview.account", ["backend"]],
] as const)("%s", (_what, statement, may: readonly string[]) => {
  test.each(ROLES)("is deleted by %s only where its work needs it", async (role) => {
    expect(await answerTo(role, statement)).toBe(may.includes(role) ? "allowed" : "42501");
  });
});

test("migrator is no superuser and holds only LOGIN and CREATEROLE", async () => {
  expect(
    await postgres.sql(
      database,
      `SELECT rolcanlogin, rolcreaterole, rolsuper, rolcreatedb, rolreplication, rolbypassrls
         FROM pg_roles WHERE rolname = 'migrator'`,
    ),
  ).toBe("t|t|f|f|f|f");
});
