---
title: "Create and apply database migrations"
description: "Generate Drizzle v1 migrations while preserving Unset's history, permissions and rollback safeguards."
params:
  doc_kind: guide
---

Unset uses Drizzle ORM and Kit `1.0.0-rc.6`. Generate changes from the owning schema, review the SQL, then
apply them through the API's migration runner. It owns role checks, locking and history validation;
`drizzle-kit push` and `drizzle-kit migrate` bypass those safeguards and must not be used.

## Generate and review a change

Use Bun `1.4.5` and installed workspace dependencies. From `apps/api`:

```sh
bun run db:generate --name <change>
bun run db:check
```

Edit the app schema in `packages/db/src/schema.ts`. For Better Auth changes, update its configuration and
run `bun run auth:generate`, then re-apply what the committed `src/adapters/auth/schema.ts` adds to the generated
output (its header lists it: `timestamptz` columns, defaults, constraint and index names, the foreign keys and the
checks). `bun run auth:check` does not see these; the catalog test below does. Use `--custom` only for SQL that the
Drizzle schema cannot express.

Kit writes `<timestamp>_<name>/migration.sql` and `snapshot.json` under
`src/adapters/postgres/migrations`. Keep snapshots with their SQL and retain the complete history.
Every SQL file begins with `-- phase: expand` or `-- phase: contract`. Expand migrations must remain
compatible with the previous release. SQL lint rejects in an expand file: any `DROP` of a table, column, schema,
index, type, domain, routine, view, trigger, sequence, policy, extension or role, and `DROP CONSTRAINT`; renaming;
type changes; `SET NOT NULL`; `ADD COLUMN ... NOT NULL` with no `DEFAULT` (`DEFAULT NULL` does not count); `ADD` of a
foreign key, check, unique, primary key or exclusion constraint to a table this file does not create, unless it is
`NOT VALID` or `USING INDEX` (those only avoid a scan of existing rows under a lock; a new rule can still break the
previous release, so review it); `SET SCHEMA`; truncation; and
`REVOKE` unless `PUBLIC` is its only grantee. A contract file may do these. The lint reads text, so a keyword inside a
string also counts: it fails closed. Each created index needs adjacent `-- query:` and `-- why:` comments.

A contract file may change a table, but some changes hold a lock that blocks every read and write while PostgreSQL
rewrites or scans the table: a column type change, `SET NOT NULL`, `CLUSTER`, and adding a constraint that is not
`NOT VALID` ([ALTER TABLE notes](https://www.postgresql.org/docs/18/sql-altertable.html#SQL-ALTERTABLE-NOTES)). The lint
refuses each of these (`locks_table`) on a table the file does not create, unless the line just above says
`-- lock: <why>`, for example that the table is small. For a constraint, add it `NOT VALID` and then
`VALIDATE CONSTRAINT`, which lets reads and writes continue. Contract files named before `20261209000000` were applied
before this rule, so the runner does not apply it to them; their bytes must not change.

`CREATE INDEX CONCURRENTLY` and `DROP INDEX CONCURRENTLY` are refused in both phases: the runner applies all pending
files in one transaction, where PostgreSQL rejects them (SQLSTATE 25001). A plain `CREATE INDEX` blocks writes to the
table while it builds and gives up at the role's `lock_timeout`, so build one on a populated table only after
agreeing how it is run. There is no non-transactional phase.
Review generated SQL and test failure paths; generation does not apply it.

`db:check` generates against a temporary copy and accepts only structured `no_changes` output with
unchanged files. It never writes committed history. This compares the schemas with the latest snapshot, not with a
database or its applied history.

`schema-catalog.integration.test.ts` does compare them with a database: it migrates a disposable one and checks each
table's columns (type, `NOT NULL`, whether a default exists), primary key, unique constraints, indexes, foreign keys
and check names against the Drizzle schemas, in both directions. The hand-written migrations (0003 to 0008) are the
source of truth for the auth tables and the `types.did`/`types.sealed` domains. The migration `align_schema_snapshot`
changes no table; it only moves the snapshot baseline to the corrected schemas, so its SQL is `SELECT 1`. Do not
copy that pattern for a real change.

## Apply through the existing runner

The existing `bun run migrate` process uses the separately provisioned migrator connection. Verify its
target and task authorization before invoking it; deployment supplies credentials through existing
file-based configuration. Application and auth runtime roles do not apply migrations.

The runner lints local SQL before connecting, checks `current_user`, takes a session advisory lock, then
compares applied hashes. It rejects an edited applied migration and a missing folder that sorts before
an already-applied folder. If the database has migrations absent from this checkout, it reports
`database_ahead` and applies nothing, supporting rollback to compatible application code. This does not
make an incompatible contract migration reversible: once a contract file has run, restoring the previous images is
safe only if that release works with the changed schema, and otherwise needs a database restore. There are no down
migrations.

Drizzle's ledger upgrade and all pending SQL run inside one outer transaction. Failure rolls both back;
closing the connection releases its lock. Logs carry fixed reasons, counts and SQLSTATE values, not
driver messages or row contents.

## Compatibility with the original history

The v1 conversion preserves all nine original SQL files byte-for-byte. Folder names retain original
ordinals, such as `20261125225306_0004_sealed_type`, so same-second migrations retain their intended order.
Original millisecond timestamps were not rewritten.

`legacy-journal.json` maps those original timestamps to converted folder names. Keep this finite mapping
unchanged; new v1 migrations do not need entries. It lets the runner verify old ledger hashes before
Drizzle fills the new `name` column. Existing ledger IDs, hashes and timestamps remain intact, and applied
SQL is not replayed. An old ledger without this mapping is refused.

The conversion is already in source. Do not run `up` as a deployment step, regenerate old SQL, delete
applied folders or use conflict repair to reset a database. If history cannot be matched, restore the
correct source history and investigate before applying anything.

## Verify before deployment

Run API type/boundary checks, `auth:check`, `db:check` and PostgreSQL/auth integration suites against an
explicitly selected disposable server. The test helper creates temporary databases and changes test
role passwords; never point it at a shared or live database. Serialize suites sharing a fixture.
For the complete API check, select OpenSSL 3 on `PATH` for its disposable TLS fixtures; the macOS
LibreSSL binary produced EC decoding errors in the verified Bun 1.4.5 test environment.
The [egress fixtures](../src/adapters/egress/dial.test.ts) require standard IPv4 (`127.0.0.1`) and IPv6 (`::1`)
loopback support. The earlier v1 upgrade and merged runtime OpenAPI contracts passed a complete Linux
check with Bun 1.4.5: 865 tests, zero failures, including migration and auth regressions.
Verify deployment backup/recovery separately before a live ledger upgrade.

Implementation: [runner](../src/adapters/postgres/migrate.ts), [regression tests](../src/adapters/postgres/migrate.test.ts),
[SQL lint](../src/adapters/postgres/sql-lint.ts), [drift check](../scripts/migrations-check.ts).
Upstream: [upgrade guide](https://orm.drizzle.team/docs/upgrade-v1) and
[pinned RC6 migration program](https://github.com/drizzle-team/drizzle-orm/blob/f163324decffcc67b47c6f3dda43ca7bb5aaec49/drizzle-orm/src/up-migrations/pg-program.ts).
