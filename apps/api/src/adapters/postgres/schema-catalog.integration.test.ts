// The Drizzle schemas (packages/db/src/schema.ts for `app`, src/adapters/auth/schema.ts for `auth`) against the
// catalog of a database the repository's migrations built. `db:check` compares the schemas to the committed
// snapshots only, so without this a schema can drift from the real tables unseen: a column type, a time zone, an
// index or constraint name. The migrations are the source of truth; a mismatch here means fix the schema (or add
// the migration). Compared: columns (type, NOT NULL, whether a default exists), primary key, unique constraints and
// indexes (name, uniqueness, column list), foreign keys (name, columns, target, delete action) and check names. The
// text of a check is not compared: Postgres rewrites it (`IN (...)` becomes `= ANY (ARRAY[...])`), so only its name is.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as appSchema from "../../../../../packages/db/src/schema.ts";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as authSchema from "../auth/schema.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

let postgres: TestPostgres;
let database: string;

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
});
afterAll(() => postgres.stop());

const tablesOf = (module: Record<string, unknown>): PgTable[] =>
  Object.values(module).filter((value): value is PgTable => is(value, PgTable));

const ACTIONS: Record<string, string> = {
  a: "no action",
  r: "restrict",
  c: "cascade",
  n: "set null",
  d: "set default",
};

/** What Drizzle says a table is, in the shape `catalog` reads from pg_catalog. */
function expected(table: PgTable) {
  const config = getTableConfig(table);
  const fkTarget = (reference: ReturnType<(typeof config.foreignKeys)[number]["reference"]>) => {
    const target = getTableConfig(reference.foreignTable);
    return `${target.schema ?? "public"}.${target.name}(${reference.foreignColumns.map((c) => c.name).join(",")})`;
  };
  return {
    columns: Object.fromEntries(
      config.columns.map((column) => [
        column.name,
        {
          type: column.getSQLType() + "[]".repeat(column.dimensions ?? 0),
          notNull: column.notNull,
          hasDefault: column.default !== undefined,
        },
      ]),
    ),
    primaryKey: [
      ...config.columns.filter((c) => c.primary).map((c) => c.name),
      ...config.primaryKeys.flatMap((k) => k.columns.map((c) => c.name)),
    ].sort(),
    uniques: Object.fromEntries<string>(
      config.uniqueConstraints.map((u) => [u.getName() ?? "?", u.columns.map((c) => c.name).join(",")]),
    ),
    indexes: Object.fromEntries<string>(
      config.indexes.map((i) => [
        i.config.name ?? "?",
        `${i.config.unique ? "unique " : ""}(${i.config.columns.map((c) => ("name" in c ? c.name : "?")).join(",")})`,
      ]),
    ),
    foreignKeys: Object.fromEntries(
      config.foreignKeys.map((fk) => {
        const reference = fk.reference();
        return [
          fk.getName(),
          `${reference.columns.map((c) => c.name).join(",")} -> ${fkTarget(reference)} on delete ${fk.onDelete ?? "no action"}`,
        ];
      }),
    ),
    checks: config.checks.map((c) => c.name).sort(),
  };
}

/** The same shape, read from the migrated database. */
async function catalog(schema: string, name: string): Promise<ReturnType<typeof expected>> {
  // Quoted, so a camel-case name (Better Auth's `twoFactor`) is not folded to lower case.
  const rel = `'${schema}."${name}"'::regclass`;
  const rows = async (query: string) =>
    (await postgres.sql(database, query))
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => line.split("|"));
  const columns = await rows(`SELECT attname, format_type(atttypid, atttypmod), attnotnull, atthasdef
    FROM pg_attribute WHERE attrelid = ${rel} AND attnum > 0 AND NOT attisdropped ORDER BY attname COLLATE "C"`);
  const constraints = await rows(`SELECT c.conname, c.contype,
      (SELECT string_agg(a.attname, ',' ORDER BY k.ord) FROM unnest(c.conkey) WITH ORDINALITY AS k(num, ord)
         JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.num),
      c.confrelid::regclass::text, c.confdeltype,
      (SELECT string_agg(a.attname, ',' ORDER BY k.ord) FROM unnest(c.confkey) WITH ORDINALITY AS k(num, ord)
         JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.num)
    FROM pg_constraint c WHERE c.conrelid = ${rel} ORDER BY c.conname COLLATE "C"`);
  const indexes = await rows(`SELECT i.relname, x.indisunique,
      (SELECT string_agg(a.attname, ',' ORDER BY k.ord) FROM unnest(x.indkey::int2[]) WITH ORDINALITY AS k(num, ord)
         JOIN pg_attribute a ON a.attrelid = x.indrelid AND a.attnum = k.num WHERE k.ord <= x.indnkeyatts)
    FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid
    WHERE x.indrelid = ${rel}
      AND NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conindid = x.indexrelid) ORDER BY i.relname COLLATE "C"`);
  const of = (kind: string) => constraints.filter((c) => c[1] === kind);
  return {
    columns: Object.fromEntries(
      columns.map(([attname, type, notNull, hasDefault]) => [
        attname ?? "?",
        { type: type ?? "?", notNull: notNull === "t", hasDefault: hasDefault === "t" },
      ]),
    ),
    primaryKey: of("p")
      .flatMap((c) => (c[2] ?? "").split(","))
      .sort(),
    uniques: Object.fromEntries(of("u").map((c) => [c[0] ?? "?", c[2] ?? "?"])),
    indexes: Object.fromEntries(
      indexes.map(([relname, unique, keys]) => [relname ?? "?", `${unique === "t" ? "unique " : ""}(${keys})`]),
    ),
    foreignKeys: Object.fromEntries(
      of("f").map((c) => [
        c[0] ?? "?",
        // regclass quotes a name that needs it (`auth."user"`); Drizzle's side never does.
        `${c[2]} -> ${c[3]?.replaceAll('"', "")}(${c[5]}) on delete ${ACTIONS[c[4] ?? "a"]}`,
      ]),
    ),
    checks: of("c")
      .map((c) => c[0] ?? "")
      .sort(),
  };
}

describe("the Drizzle schemas describe the migrated database", () => {
  for (const [label, tables] of [
    ["app", tablesOf(appSchema)],
    ["auth", tablesOf(authSchema)],
  ] as const) {
    test(`${label}_has_tables`, () => {
      expect(tables.length).toBeGreaterThan(0);
    });
    for (const table of tables) {
      const { schema, name } = getTableConfig(table);
      test(`${schema}.${name}`, async () => {
        expect(expected(table)).toEqual(await catalog(schema ?? "public", name));
      });
    }
  }

  test("every table in the app, door, appview, evidence and auth schemas is declared", async () => {
    const declared = [...tablesOf(appSchema), ...tablesOf(authSchema)].map((t) => {
      const { schema, name } = getTableConfig(t);
      return `${schema}.${name}`;
    });
    const real = (
      await postgres.sql(
        database,
        `SELECT table_schema || '.' || table_name FROM information_schema.tables
          WHERE table_schema IN ('app', 'appview', 'auth', 'door', 'evidence') AND table_type = 'BASE TABLE' ORDER BY table_schema || '.' || table_name COLLATE "C"`,
      )
    ).split("\n");
    expect(declared.sort((a, b) => (a < b ? -1 : 1))).toEqual(real);
  });
});
