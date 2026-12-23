---
title: "Create and apply database migrations"
description: "Generate Drizzle v1 migrations while preserving Unset's history, permissions and rollback safeguards."
params:
  doc_kind: guide
---

Unset uses Drizzle ORM and Kit `1.0.0-rc.6`. Generate changes from the owning schema, review the SQL, then
apply them through `packages/db`'s migration command, the only one. It owns role checks, locking and history validation;
`drizzle-kit push` and `drizzle-kit migrate` bypass those safeguards and must not be used.

## Generate and review a change

Use Bun `1.5.0` and installed workspace dependencies. From `packages/db` (or `apps/api`, which
forwards both):

```sh
bun run db:generate --name <change>
bun run db:check
```

Edit the app schema in `packages/db/src/schema.ts`. For Better Auth changes, update its configuration and
run `bun run auth:generate`, then re-apply what the committed `packages/db/src/auth-schema.ts` adds to the generated
output (its header lists it: `timestamptz` columns, defaults, constraint and index names, the foreign keys and the
checks). `bun run auth:check` does not see these; the catalog test below does. Use `--custom` only for SQL that the
Drizzle schema cannot express.

Kit writes `<timestamp>_<name>/migration.sql` and `snapshot.json` under
`packages/db/migrations`. Keep snapshots with their SQL and retain the complete history.
Every SQL file begins with `-- phase: expand` or `-- phase: contract`. Expand migrations must remain
compatible with the previous release. SQL lint rejects in an expand file: any `DROP` of a table, column, schema,
index, type, domain, routine, view, trigger, sequence, policy, extension or role, and `DROP CONSTRAINT`; renaming;
type changes; `SET NOT NULL`; `ADD COLUMN ... NOT NULL` with no `DEFAULT` (`DEFAULT NULL` does not count); `ADD` of a
foreign key, check, unique, primary key or exclusion constraint to a table this file does not create, unless it is
`NOT VALID` or `USING INDEX` (those only avoid a scan of existing rows under a lock; a new rule can still break the
previous release, so review it); `SET SCHEMA`; truncation; and
`REVOKE` unless `PUBLIC` is its only grantee. A contract file may do these. The lint reads text, so a keyword inside a
string also counts: it fails closed. Each created index needs adjacent `-- query:` and `-- why:` comments.

A contract file may lock a table while every row is rewritten, scanned or updated, which stops writes (and, under
`ACCESS EXCLUSIVE`, reads) on a busy table for that long. So each statement in a contract file that changes a column's type, sets
`NOT NULL`, adds a constraint checked against existing rows (no `NOT VALID` or `USING INDEX`), or runs an `UPDATE`
or `DELETE` with no `WHERE` needs a `-- lock: <reason>` line among the comments just above it, saying why the lock is
acceptable (the table is small, or the deploy is planned around it). A table the same file creates is exempt. Applied
files from before 2026-12-09 are not checked, since they cannot change. Prefer `ADD CONSTRAINT ... NOT VALID` followed
by `VALIDATE CONSTRAINT`, which takes a weaker lock.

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
source of truth for the auth tables and the `types.did`/`types.sealed` domains, and `sign_in_jwe` for `types.jwe`. The migration `align_schema_snapshot`
changes no table; it only moves the snapshot baseline to the corrected schemas, so its SQL is `SELECT 1`. Do not
copy that pattern for a real change.

## Apply through the one command

`bun run migrate` in `packages/db` (`src/migrate-cli.ts`) uses the separately provisioned migrator connection. Verify
its target and task authorization before invoking it; deployment supplies credentials through existing
file-based configuration. Application and auth runtime roles do not apply migrations.

The API image holds the command, so the image that needs a schema also brings it there. The command takes no input and
ends with an exit code, so it runs the same as a one-shot Compose service (`migrate`) or a Kubernetes Job: image
arguments `/app/packages/db/src/migrate-cli.ts`, the `PG_*` configuration, and the role password files in
`/run/secrets`.

| Exit | Meaning                                                                                             |
| ---- | --------------------------------------------------------------------------------------------------- |
| 0    | Every migration is applied and the role passwords are set, or the database is ahead of this release |
| 1    | It could not finish (connection, role, lock, SQL or password file); see below what is in place      |
| 2    | An applied migration was edited                                                                     |
| 3    | A pending migration does not follow the applied ones, or an applied one has no file here            |
| 78   | The configuration is invalid                                                                        |

A run does two things, each complete by itself: first all pending migrations in one transaction, then all role passwords
in another. Cut off in the first, it leaves nothing applied. Cut off in the second, or stopped there by a password file,
it leaves the migrations applied and every password as it was. Both must succeed (exit 0) before the new version starts,
and running it again is the repair after any of these. Postgres may hold the lock of a run that was cut off until its
statement ends, and the next run waits up to a minute for it.

A run works in one session, which holds its lock. When that session ends, the run stops with `connection_lost` before
the next statement and never connects again.

The role passwords are read and set in that session before the lock is released, so two runs never interleave them. The lock does not
know which files are newer: the run that takes it last wins. Rotate a password only when no other run can overlap
([staging](../../../deploy/environments/staging/README.md)).

## The check at startup

The API and the indexer never apply migrations. Before opening a pool each compares its own migration
files with the ledger, as its own role (`schemaState` in `packages/db`), and exits 1 with `database.schema_refused` if
one is missing, was applied from other SQL, or the ledger cannot be read. Where the command would refuse as well it gives
the same answer: `out_of_order`, `applied_file_missing` or `mixed_history`. While Postgres does not answer it retries for
about 31 seconds first. A database ahead of the release is accepted, so an older release starts after a rollback.
A database from before `ledger_read` (2026-12-22) reports `ledger_unreadable`, since that migration grants the reading.
The chat door makes no such check.

The same check reads what each login may do. Postgres lets every login take any advisory lock and store large objects, which
belong to no table, so that no deletion or export would find them. Only the superuser can take that back, so the step that
makes the database does (`packages/db/src/public-rights.ts` lists the rights), and a migration gives each process the locks
it needs:

- **A login cannot come in,** as it is not there, has no `LOGIN` or may not connect to this database:
  `database.schema_refused` with `login_missing`, exit 1. `plugin_operator` is optional. Whether its password is right shows
  only when it signs in.
- **A login lacks a lock its work needs:** `database.schema_refused` with `locks_refused`, exit 1.
- **A login may do more than it needs,** as in a database where the step did not run: where every account is a test account
  the process logs the error `database.rights_open`, and starts. Anywhere else neither the API nor the indexer does:
  `database.schema_refused` with `rights_open`, exit 1. `WEB_ORIGIN` and `PICTURE_CHECK` decide, as for the known-abuse
  picture list, and the indexer is given the API's.

The line has how many there are as `count`, and the first login and right as `role` and `right`. When rights are open, run
[`close-public-rights.sql`](../../../deploy/services/postgres/close-public-rights.sql) there once, as the superuser. It
closes what everyone was given. A right somebody gave one login, or a group it is in, stays, and nothing takes it away by
itself. This lists every right with who was given it (empty or `=X` is everyone, `door=X` that login, another name a group). Compare
it with `LOCK_RIGHTS` in `public-rights.ts`:

```sql
SELECT r.rolname, p.oid::regprocedure AS "right", p.proacl
  FROM pg_proc p, pg_roles r
 WHERE r.rolname IN ('migrator', 'backend', 'backend_auth', 'door', 'indexer', 'plugin_operator')
   AND p.proname ~ '^(pg_(try_)?advisory_(xact_)?lock|lo_|loread$|lowrite$)'
   AND has_function_privilege(r.oid, p.oid, 'EXECUTE')
 ORDER BY 1, 2;
```

Then `REVOKE EXECUTE ON FUNCTION <right> FROM <login>`, or `REVOKE <group> FROM <login>` once you know what else the group
gives it. For `connect(<database>)` it is `REVOKE CONNECT ON DATABASE <database> FROM <login>`. A missing lock is given
with `GRANT EXECUTE ON FUNCTION <right> TO <login>`, and a login comes in again with `ALTER ROLE <login> LOGIN` and
`GRANT CONNECT ON DATABASE <database> TO <login>`.

A migration that needs a lock function `migrator` does not hold fails with 42501: add it to the list, to the places its
test names, and run the file on every database that exists.

The runner lints local SQL before connecting, checks `current_user`, takes a session advisory lock, then
compares applied hashes. It rejects an edited applied migration and a missing folder that sorts before
an already-applied folder (`out_of_order`). It also rejects a ledger with a migration from before its newest known one that
has no folder here (`applied_file_missing`): no rollback leads there, so the folder was deleted or renamed. Bring it back
with its SQL unchanged. If the database has every migration of this checkout and more, it reports
`database_ahead` and applies nothing, supporting rollback to compatible application code. If it has others but lacks one of this checkout, the histories have
parted and the run fails with `mixed_history`; the startup check gives the same answer. This does not
make an incompatible contract migration reversible.

Drizzle's ledger upgrade and all pending SQL run inside one outer transaction. Failure rolls both back;
closing the connection releases its lock. Logs carry fixed reasons, counts and SQLSTATE values, not
driver messages or row contents.

## Before the first run of this release on an older database

For a database last migrated before `lock_rights` (2026-12-23). A new environment starts empty and needs none of this.

- **Close the rights** with `close-public-rights.sql`, as above.
- **Is `plugin_operator` in use?** Put its password in `pg_plugin_operator_password` before the first run, which then keeps
  it. The earlier release left no mark on a password it set, so a run without the file takes it away, and one with an empty
  file switches the login off, as always.
- **Look for holds without an end.** A hold is never made shorter, so one to `infinity` or a mistyped year stays for good.
  A person decides about each, and nothing is shortened by itself:

  ```sql
  SELECT id, notified_at, held_until FROM evidence.package WHERE held_until > now() + interval '5 years';
  ```

- **Expect the inbox to wait** while `notice_arrival` runs. It writes every row of `app.notification` once and holds the
  table until the run commits. With 20,000 rows that was under a second; measure it on a copy of a much larger one.
- **A notice stored just then:** while the release from before `notice_arrival` still runs beside a later one, a notice it
  is storing at that moment can count as seen before it was shown.

An image without the migration `lock_rights` takes an empty `pg_plugin_operator_password` for a password that is too short, and its
migration stops. To go back to one, deploy that commit with its own scripts and secrets.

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

Run `packages/db`'s tests, API type/boundary checks, `auth:check`, `db:check` and PostgreSQL/auth integration suites against an
explicitly selected disposable server. The test helper creates temporary databases and changes test
role passwords; never point it at a shared or live database. Serialize suites sharing a fixture.
The [egress fixtures](../src/libs/egress/dial.test.ts) require standard IPv4 (`127.0.0.1`) and IPv6 (`::1`)
loopback support.
Verify deployment backup/recovery separately before a live ledger upgrade.

Implementation: [runner](../../../packages/db/src/migrate.ts), [regression tests](../../../packages/db/src/migrate.test.ts),
[SQL lint](../../../packages/db/src/sql-lint.ts), [startup check](../../../packages/db/src/schema-state.ts), [drift check](../../../packages/db/scripts/migrations-check.ts).
Upstream: [upgrade guide](https://orm.drizzle.team/docs/upgrade-v1) and
[pinned RC6 migration program](https://github.com/drizzle-team/drizzle-orm/blob/f163324decffcc67b47c6f3dda43ca7bb5aaec49/drizzle-orm/src/up-migrations/pg-program.ts).
