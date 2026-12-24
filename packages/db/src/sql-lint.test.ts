// What an expand migration may not do, and the index comment rule, read from SQL text.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lintMigration } from "./sql-lint.ts";

const root = mkdtempSync(join(tmpdir(), "unset-sqllint-"));
mkdirSync(join(root, "domains", "x"), { recursive: true });
writeFileSync(join(root, "domains", "x", "repo.ts"), "export {};\n");
mkdirSync(join(root, "src", "libs", "x"), { recursive: true });
writeFileSync(join(root, "src", "libs", "x", "store.ts"), "export {};\n");

const repo = { root, checkQueryFiles: true } as const;
const expand = (sql: string) => lintMigration(`-- phase: expand\n${sql}`, "expand", repo);
const contract = (sql: string) => lintMigration(`-- phase: contract\n${sql}`, "contract", repo);

describe("expand lint", () => {
  test("expand_lint_refuses_breaking_changes", () => {
    expect(expand("ALTER TABLE x DROP COLUMN y;")).toEqual([{ line: 2, rule: "drop" }]);
    expect(expand("ALTER TABLE x DROP y;")).toEqual([{ line: 2, rule: "drop" }]);
    expect(expand("DROP TABLE x;")).toEqual([{ line: 2, rule: "drop" }]);
    expect(expand("drop schema s cascade;")).toEqual([{ line: 2, rule: "drop" }]);
    expect(expand("DROP INDEX x_idx;")).toEqual([{ line: 2, rule: "drop" }]);
    expect(expand("ALTER TABLE x RENAME TO z;")).toEqual([{ line: 2, rule: "rename" }]);
    expect(expand("ALTER TABLE x\n  ALTER COLUMN y TYPE bigint;")).toEqual([{ line: 3, rule: "alter_type" }]);
    expect(expand("ALTER TABLE x ALTER COLUMN y SET DATA TYPE text;")).toEqual([{ line: 2, rule: "alter_type" }]);
    expect(expand("SELECT 1;\nALTER TABLE x ALTER COLUMN y SET NOT NULL;")).toEqual([
      { line: 3, rule: "set_not_null" },
    ]);
    expect(expand("TRUNCATE x;")).toEqual([{ line: 2, rule: "truncate" }]);
  });

  test("expand_lint_allows_additions", () => {
    expect(expand("CREATE TABLE x (id int PRIMARY KEY);\nALTER TABLE x ADD COLUMN y text;")).toEqual([]);
    expect(expand("ALTER TABLE x ALTER COLUMN y DROP NOT NULL;")).toEqual([]);
    expect(expand("ALTER TABLE x ALTER COLUMN y DROP DEFAULT;")).toEqual([]);
    expect(expand("ALTER TABLE x ADD COLUMN y int NOT NULL DEFAULT 0;")).toEqual([]);
    expect(expand("ALTER TABLE x ADD COLUMN y int GENERATED ALWAYS AS IDENTITY NOT NULL;")).toEqual([]);
    expect(expand("ALTER TABLE x ADD COLUMN y numeric(10, 2) DEFAULT 0 NOT NULL;")).toEqual([]);
    expect(expand("ALTER TABLE x ADD CONSTRAINT x_y FOREIGN KEY (y) REFERENCES z (id) NOT VALID;")).toEqual([]);
    expect(expand("ALTER TABLE x ADD CONSTRAINT x_y CHECK (y > 0) NOT VALID;")).toEqual([]);
    expect(expand("ALTER TABLE x ADD CONSTRAINT x_y UNIQUE USING INDEX x_y_idx;")).toEqual([]);
    expect(expand("REVOKE ALL ON DATABASE d FROM PUBLIC;")).toEqual([]);
    expect(expand("ALTER DEFAULT PRIVILEGES FOR ROLE m REVOKE EXECUTE ON ROUTINES FROM PUBLIC;")).toEqual([]);
    expect(expand("-- REVOKE INSERT ON t FROM backend is only a comment\nSELECT 1;")).toEqual([]);
    expect(expand("-- DROP TABLE x is only a comment\nSELECT 1;")).toEqual([]);
  });

  test("expand_lint_refuses_what_the_previous_release_still_uses", () => {
    expect(expand("ALTER TABLE x ADD COLUMN y text NOT NULL;")).toEqual([{ line: 2, rule: "add_not_null" }]);
    expect(expand("ALTER TABLE x ADD COLUMN y text DEFAULT NULL NOT NULL;")).toEqual([
      { line: 2, rule: "add_not_null" },
    ]);
    expect(expand("ALTER TABLE x ADD y text NOT NULL;")).toEqual([{ line: 2, rule: "add_not_null" }]);
    expect(
      expand("ALTER TABLE x ADD COLUMN a int DEFAULT 0 NOT NULL,\n  ADD COLUMN b numeric(10, 2) NOT NULL;"),
    ).toEqual([{ line: 3, rule: "add_not_null" }]);
    expect(expand("REVOKE INSERT ON x FROM backend;")).toEqual([{ line: 2, rule: "revoke" }]);
    expect(expand("REVOKE ALL ON x FROM backend, PUBLIC;")).toEqual([{ line: 2, rule: "revoke" }]);
    expect(expand("REVOKE SELECT ON app.notification FROM PUBLIC, backend;")).toEqual([{ line: 2, rule: "revoke" }]);
    expect(expand("REVOKE SELECT ON x FROM backend, PUBLIC CASCADE;")).toEqual([{ line: 2, rule: "revoke" }]);
    expect(expand("DO $$ BEGIN EXECUTE 'REVOKE ALL ON x FROM PUBLIC, backend'; END $$;")).toEqual([
      { line: 2, rule: "revoke" },
    ]);
    expect(expand("REVOKE ALL ON x;")).toEqual([{ line: 2, rule: "revoke" }]);
    for (const kind of ["TYPE", "DOMAIN", "FUNCTION", "VIEW", "TRIGGER", "SEQUENCE", "MATERIALIZED VIEW", "ROLE"]) {
      expect(expand(`DROP ${kind} IF EXISTS s.n;`)).toEqual([{ line: 2, rule: "drop" }]);
    }
    expect(expand("ALTER TABLE x DROP CONSTRAINT x_fkey;")).toEqual([{ line: 2, rule: "drop_constraint" }]);
    expect(expand("ALTER TABLE x ADD CONSTRAINT x_fkey FOREIGN KEY (y) REFERENCES z (id);")).toEqual([
      { line: 2, rule: "add_constraint" },
    ]);
    expect(expand("ALTER TABLE x ADD FOREIGN KEY (y) REFERENCES z (id);")).toEqual([
      { line: 2, rule: "add_constraint" },
    ]);
    expect(expand("ALTER TABLE x ADD CHECK (y > 0);")).toEqual([{ line: 2, rule: "add_constraint" }]);
    expect(expand("ALTER TABLE x ADD CONSTRAINT x_u UNIQUE (y);")).toEqual([{ line: 2, rule: "add_constraint" }]);
    expect(expand("ALTER TABLE x ADD PRIMARY KEY (y);")).toEqual([{ line: 2, rule: "add_constraint" }]);
    expect(expand("ALTER TABLE x SET SCHEMA other;")).toEqual([{ line: 2, rule: "set_schema" }]);
  });

  test.each([
    ["dashes in a string", `SELECT '--'; DROP TABLE app.x;`],
    ["dashes in a string with a doubled quote", `SELECT 'it''s --'; DROP TABLE app.x;`],
    ["dashes in an escape string", `SELECT E'\\' --'; DROP TABLE app.x;`],
    ["a backslash that ends a plain string", `SELECT '\\'; DROP TABLE app.x; --'`],
    ["dashes in a quoted name", `SELECT 1 AS "--"; DROP TABLE app.x;`],
    ["dashes in a dollar-quoted string", `SELECT $a$ -- $a$; DROP TABLE app.x;`],
    ["a quote in a comment in a function body", `DO $$ BEGIN -- it's\n END $$; SELECT '--'; DROP TABLE app.x;`],
    ["a comment opened in a string", `SELECT '/*'; DROP TABLE app.x; SELECT '*/';`],
    ["a comment opened in a line comment", `-- /*\nDROP TABLE app.x; -- */`],
    ["a block comment between the words", `DROP /* a */ TABLE app.x;`],
    ["a block comment in a block comment", `DROP /* a /* b */ c */ TABLE app.x;`],
    ["a block comment in a function body", `DO $$ BEGIN DROP /* a */ TABLE app.x; END $$;`],
    ["a dollar sign in a name", `SELECT a$b$ FROM t; -- $b$\nDROP TABLE app.x;`],
  ])("an_expand_file_drops_nothing_behind_%s", (_what, sql) => {
    const line = sql.slice(0, sql.indexOf("DROP")).split("\n").length + 1;
    expect(expand(sql)).toEqual([{ line, rule: "drop" }]);
  });

  test.each([
    `/* DROP TABLE app.x; */ SELECT 1;`,
    `/* a /* b */ DROP TABLE app.x; */ SELECT 1;`,
    `DO $$ BEGIN /* DROP TABLE app.x; */ END $$;`,
    `SELECT '--'; -- DROP TABLE app.x;`,
  ])("a_comment_drops_nothing: %s", (sql) => {
    expect(expand(sql)).toEqual([]);
  });

  test("constraints_on_a_table_this_file_creates_are_allowed", () => {
    // What Drizzle Kit writes for a new table with a foreign key: the table, then a separate ALTER TABLE.
    const created =
      'CREATE TABLE "app"."child" ("id" uuid PRIMARY KEY, "parent" uuid NOT NULL);\n--> statement-breakpoint\n';
    expect(
      expand(
        `${created}ALTER TABLE "app"."child" ADD CONSTRAINT "child_parent_fkey" FOREIGN KEY ("parent") REFERENCES "app"."p"("id");`,
      ),
    ).toEqual([]);
    expect(expand(`${created}ALTER TABLE app.child ADD CONSTRAINT c_u UNIQUE (parent);`)).toEqual([]);
    expect(expand(`${created}ALTER TABLE app.child ADD COLUMN extra text NOT NULL;`)).toEqual([]);
    // Another table, or a constraint on the new table that follows an ALTER of a different one, is still refused.
    expect(expand(`${created}ALTER TABLE app.other ADD CHECK (x > 0);`)).toEqual([{ line: 4, rule: "add_constraint" }]);
    expect(expand(`${created}ALTER TABLE app.other ADD COLUMN extra text NOT NULL;`)).toEqual([
      { line: 4, rule: "add_not_null" },
    ]);
  });

  test("concurrently_is_refused_in_both_phases_because_the_runner_uses_one_transaction", () => {
    const index = "-- query: domains/x/repo.ts\n-- why: speed\nCREATE INDEX CONCURRENTLY x_idx ON x (y);";
    expect(expand(index)).toEqual([{ line: 4, rule: "concurrently" }]);
    expect(contract(index)).toEqual([{ line: 4, rule: "concurrently" }]);
    expect(expand("DROP INDEX CONCURRENTLY IF EXISTS x_idx;").map((p) => p.rule)).toEqual(["concurrently", "drop"]);
  });

  // TRUNCATE as a trigger event is protective, not a statement.
  test("trigger_event_list_allowed", () => {
    const trigger =
      "CREATE TRIGGER chain_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON audit.chain " +
      "FOR EACH STATEMENT EXECUTE FUNCTION audit.refuse_change();";
    expect(expand(trigger)).toEqual([]);
    expect(expand("CREATE TRIGGER t_x AFTER TRUNCATE ON t FOR EACH STATEMENT EXECUTE FUNCTION f();")).toEqual([]);
    expect(
      expand("CREATE OR REPLACE TRIGGER t_x\n  BEFORE DELETE\n  OR TRUNCATE\n  ON t\n  EXECUTE FUNCTION f();"),
    ).toEqual([]);
  });

  test("truncate_statement_still_refused", () => {
    const refused = { rule: "truncate" };
    expect(expand("TRUNCATE t;")).toEqual([{ line: 2, ...refused }]);
    expect(expand("SELECT 1;\nTRUNCATE TABLE ONLY t;")).toEqual([{ line: 3, ...refused }]);
    expect(expand("CREATE FUNCTION f() RETURNS void LANGUAGE sql AS $$\n  TRUNCATE t;\n$$;")).toEqual([
      { line: 3, ...refused },
    ]);
    expect(expand("DO $$ BEGIN EXECUTE 'TRUNCATE t'; END $$;")).toEqual([{ line: 2, ...refused }]);
    expect(expand("SELECT 'a OR TRUNCATE b';")).toEqual([{ line: 2, ...refused }]);
    expect(expand("-- do this BEFORE\nTRUNCATE t;")).toEqual([{ line: 3, ...refused }]);
    expect(expand("CREATE TRIGGER x BEFORE UPDATE OF c OR TRUNCATE ON t EXECUTE FUNCTION f();")).toEqual([
      { line: 2, ...refused },
    ]);
    expect(expand("CREATE TRIGGER x AFTER INSERT ON t EXECUTE FUNCTION f('TRUNCATE');")).toEqual([
      { line: 2, ...refused },
    ]);
  });

  test("contract_may_remove", () => {
    expect(contract("ALTER TABLE x DROP COLUMN y;\nDROP TABLE z;\nALTER TABLE x RENAME TO w;")).toEqual([]);
    expect(contract("DROP TYPE t;\nALTER TABLE x DROP CONSTRAINT c;\nREVOKE ALL ON x FROM backend;")).toEqual([]);
    expect(contract("ALTER TABLE x ADD COLUMN y text NOT NULL;\nALTER TABLE x SET SCHEMA s;")).toEqual([]);
  });
});

describe("contract lock rule", () => {
  test("contract_lock_needs_a_reason", () => {
    expect(contract("ALTER TABLE x ALTER COLUMN y TYPE bigint;")).toEqual([{ line: 2, rule: "lock_comment" }]);
    expect(contract("ALTER TABLE x ALTER COLUMN y SET NOT NULL;")).toEqual([{ line: 2, rule: "lock_comment" }]);
    expect(contract("ALTER TABLE x ADD CONSTRAINT x_y CHECK (y > 0);")).toEqual([{ line: 2, rule: "lock_comment" }]);
    expect(contract("ALTER TABLE x\n  DROP CONSTRAINT c,\n  ADD CONSTRAINT c UNIQUE (y);")).toEqual([
      { line: 4, rule: "lock_comment" },
    ]);
    expect(contract("UPDATE x SET y = 1;")).toEqual([{ line: 2, rule: "lock_comment" }]);
  });

  test("contract_lock_with_a_reason_passes", () => {
    expect(contract("-- lock: x holds a few hundred rows\nALTER TABLE x ALTER COLUMN y TYPE bigint;")).toEqual([]);
    expect(contract("-- lock: x is small\n-- More context.\nALTER TABLE x\n  ALTER COLUMN y SET NOT NULL;")).toEqual(
      [],
    );
    expect(contract("-- lock:\nALTER TABLE x ALTER COLUMN y SET NOT NULL;")).toEqual([
      { line: 3, rule: "lock_comment" },
    ]);
  });

  test("contract_without_a_long_lock_passes", () => {
    expect(contract("ALTER TABLE x ADD CONSTRAINT x_y CHECK (y > 0) NOT VALID;")).toEqual([]);
    expect(contract("ALTER TABLE x VALIDATE CONSTRAINT x_y;")).toEqual([]);
    expect(contract("UPDATE x SET y = 1 WHERE id = 2;")).toEqual([]);
    expect(contract("GRANT SELECT, UPDATE ON x TO backend;")).toEqual([]);
    expect(
      contract("ALTER TABLE x ADD CONSTRAINT x_y FOREIGN KEY (y) REFERENCES z (id) ON UPDATE CASCADE NOT VALID;"),
    ).toEqual([]);
    expect(contract("CREATE TABLE x (y int);\nALTER TABLE x ALTER COLUMN y TYPE bigint;")).toEqual([]);
  });

  test("contract_lock_rule_can_be_off_for_applied_files", () => {
    expect(lintMigration("-- phase: contract\nUPDATE x SET y = 1;", "contract", repo, { lockComments: false })).toEqual(
      [],
    );
  });
});

describe("index comment rule", () => {
  test("index_needs_query_comment", () => {
    expect(contract("CREATE INDEX x_idx ON x (y);")).toEqual([{ line: 2, rule: "index_comment" }]);
    expect(contract("-- query: domains/x/repo.ts\nCREATE INDEX x_idx ON x (y);")).toEqual([
      { line: 3, rule: "index_comment" },
    ]);
    expect(contract("-- why: speed\n-- query: domains/x/repo.ts\nCREATE INDEX x_idx ON x (y);")).toEqual([
      { line: 4, rule: "index_comment" },
    ]);
    expect(contract("-- query: domains/x/repo.ts:findById\n-- why: unique\nCREATE UNIQUE INDEX x ON x (y);")).toEqual(
      [],
    );
    expect(expand("-- query: domains/x/repo.ts\n-- why: foreign-key\nCREATE INDEX x_idx ON x (y);")).toEqual([]);
  });

  test("index_query_names_a_file_in_the_repository", () => {
    const index = (query: string) => contract(`-- query: ${query}\n-- why: speed\nCREATE INDEX x_idx ON x (y);`);
    expect(index("domains/x/missing.ts")).toEqual([{ line: 4, rule: "index_query_file" }]);
    expect(index("../outside.ts")).toEqual([{ line: 4, rule: "index_query_file" }]);
    expect(index("/etc/passwd")).toEqual([{ line: 4, rule: "index_query_file" }]);
  });

  test("index_query_in_a_renamed_folder_is_read_at_its_new_place", () => {
    const index = (query: string) => contract(`-- query: ${query}\n-- why: speed\nCREATE INDEX x_idx ON x (y);`);
    expect(index("src/adapters/x/store.ts")).toEqual([]);
    expect(index("src/adapters/x/missing.ts")).toEqual([{ line: 4, rule: "index_query_file" }]);
  });

  test("index_query_may_name_another_app_of_the_workspace_but_nothing_beyond_it", () => {
    const outside = mkdtempSync(join(tmpdir(), "unset-sqllint-workspace-"));
    const workspace = join(outside, "unset");
    const api = join(workspace, "apps", "api");
    mkdirSync(join(workspace, "apps", "door"), { recursive: true });
    mkdirSync(api, { recursive: true });
    writeFileSync(join(workspace, "apps", "door", "store.ts"), "");
    writeFileSync(join(outside, "beyond.ts"), "");
    const index = (query: string) =>
      lintMigration(`-- phase: contract\n-- query: ${query}\n-- why: speed\nCREATE INDEX x_idx ON x (y);`, "contract", {
        root: api,
        checkQueryFiles: true,
      });
    expect(index("../door/store.ts")).toEqual([]);
    expect(index("../../../beyond.ts")).toEqual([{ line: 4, rule: "index_query_file" }]);
  });

  test("image_mode_checks_the_comments_but_not_the_query_file", () => {
    // The migrate image holds no source beyond infrastructure/postgres, so its CLI lints without the file
    // lookup, which the repository callers keep (the record's last section, architecture 02:55Z).
    const image = { root, checkQueryFiles: false } as const;
    const lint = (sql: string) => lintMigration(`-- phase: contract\n${sql}`, "contract", image);
    expect(lint("-- query: domains/x/missing.ts\n-- why: speed\nCREATE INDEX x_idx ON x (y);")).toEqual([]);
    expect(lint("-- why: speed\nCREATE INDEX x_idx ON x (y);")).toEqual([{ line: 3, rule: "index_comment" }]);
    expect(lint("-- query: domains/x/missing.ts\nCREATE INDEX x_idx ON x (y);")).toEqual([
      { line: 3, rule: "index_comment" },
    ]);
  });
});
