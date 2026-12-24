# 0017. packages/db is the one home for unset's database, through Drizzle

Status: proposed. Date: 2026-12-15, corrected 2026-12-22.

## Context

unset's own data needs one owner, so schema, roles and queries don't drift between apps. Drizzle is in our stack and
gives schema, migrations and typed queries from one documented tool. One driver keeps the code simple, while separate
database logins keep each part to the tables it needs. Better Auth's Drizzle adapter documents keeping its tables in
their own Postgres schema. MAS and Synapse ship and manage their own schemas.

## Decision

We will keep unset's schema, migrations, database roles and clients in packages/db, and reach the database only through
Drizzle, in one style, on Bun's SQL driver. We stay on the Drizzle release candidate we have pinned.

The application has two logins: one for unset's own tables, and one for Better Auth, whose tables sit in their own
schema named auth. A separate migration role owns the schema and runs migrations; the application's logins cannot
change it. Each API process starts with four pools: unset's queries, Better Auth, workflow locks and OAuth refresh
locks. Pools separate purposes, not permissions: the two lock pools use unset's own login. We will change the number
only on evidence, within the connection budget for all replicas and a rollout.

We will run one Postgres server with three separate databases: unset, mas and synapse. MAS and Synapse manage their own.

**Note, 2026-12-23: what was built.** An API process has nine pools, not four: unset's queries, leases, six for held
locks, and Better Auth. Tests showed that work with a member's server could use up the lock connections and hold itself
up: a lock taken inside another waited for a connection the outer one kept. So work whose target refuses a late write
takes a lease, which holds no connection, and the rest keeps a held lock in a small pool with others that wait on the
same thing. A lock taken inside another has a pool of its own ([0026](0026-long-work-holds-a-lease.md)). A process that also
compares or reads the public index opens pools with the `indexer` role's login. The totals stay within the budget that
`scripts/staging-connection-budget.test.ts` checks.

## Exceptions

A query Drizzle can't express uses Drizzle's raw SQL helper, with a comment. Native SQL on Bun's client is allowed where
Drizzle can't do the job: cancelling a running query, advisory locks, and roles and grants. The reason is written there.

## Consequences

One place to look for any table or role. Code written against other database clients has to move. The migration
role creates and changes the auth schema and grants Better Auth's login only what it needs at run time; that login never
creates or alters a schema.
Better Auth's adapter tests must pass on this driver before it switches, because an earlier test of Bun's driver with
another adapter failed on uuid values. The chat door's role is chat's own and doesn't count toward the two logins. Until
each step lands, today's roles, pools and migration runner stay
([what changes, and when](../current-status.md#rules-that-are-changing)).

## Alternatives considered

Kysely, plain pg, or Bun's SQL client directly: rejected for one documented tool across the repo. One login for
everything: rejected, it gives Better Auth more reach than it needs.

## Sources

- Drizzle, [Bun SQL](https://orm.drizzle.team/docs/connect-bun-sql) and
  [Schemas](https://orm.drizzle.team/docs/schemas): the Bun SQL driver and tables in their own Postgres schema.
- Better Auth, [Drizzle adapter](https://www.better-auth.com/docs/adapters/drizzle) (schemaName "auth") and
  [PostgreSQL](https://www.better-auth.com/docs/adapters/postgresql) (non-default schema and the rights its login
  needs).
- Drizzle, [sql](https://orm.drizzle.team/docs/sql): the raw SQL helper.
