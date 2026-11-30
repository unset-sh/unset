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
run `bun run auth:generate`; do not hand-edit its generated schema. Use `--custom` only for SQL that the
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

`CREATE INDEX CONCURRENTLY` and `DROP INDEX CONCURRENTLY` are refused in both phases: the runner applies all pending
files in one transaction, where PostgreSQL rejects them (SQLSTATE 25001). A plain `CREATE INDEX` blocks writes to the
table while it builds and gives up at the role's `lock_timeout`, so build one on a populated table only after
agreeing how it is run. There is no non-transactional phase.
Review generated SQL and test failure paths; generation does not apply it.

`db:check` generates against a temporary copy and accepts only structured `no_changes` output with
unchanged files. It never writes committed history. This checks schema drift, not a database's applied history.

## Apply through the existing runner

The existing `bun run migrate` process uses the separately provisioned migrator connection. Verify its
target and task authorization before invoking it; deployment supplies credentials through existing
file-based configuration. Application and auth runtime roles do not apply migrations.

The runner lints local SQL before connecting, checks `current_user`, takes a session advisory lock, then
compares applied hashes. It rejects an edited applied migration and a missing folder that sorts before
an already-applied folder. If the database has migrations absent from this checkout, it reports
`database_ahead` and applies nothing, supporting rollback to compatible application code. This does not
make an incompatible contract migration reversible.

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
Run the complete API suite on Linux: its egress fixtures bind multiple `127/8` addresses, which are not
all available by default on macOS. The v1 upgrade and merged runtime OpenAPI contracts passed a fresh
complete Linux check with Bun 1.4.5: 865 tests, zero failures, including migration and auth regressions.
Verify deployment backup/recovery separately before a live ledger upgrade.

Implementation: [runner](../src/adapters/postgres/migrate.ts), [regression tests](../src/adapters/postgres/migrate.test.ts),
[SQL lint](../src/adapters/postgres/sql-lint.ts), [drift check](../scripts/migrations-check.ts).
Upstream: [upgrade guide](https://orm.drizzle.team/docs/upgrade-v1) and
[pinned RC6 migration program](https://github.com/drizzle-team/drizzle-orm/blob/f163324decffcc67b47c6f3dda43ca7bb5aaec49/drizzle-orm/src/up-migrations/pg-program.ts).
