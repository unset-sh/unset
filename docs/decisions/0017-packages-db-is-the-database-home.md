# 0017. packages/db is the one home for unset's database, through Drizzle

Status: proposed. Date: 2026-12-15.

## Context

unset's own data needs one owner, so schema, roles and queries don't drift between apps. Drizzle is in our stack and
gives schema, migrations and typed queries from one documented tool. One driver keeps the code simple, while separate
database logins keep each part to the tables it needs. Better Auth's Drizzle adapter documents keeping its tables in
their own Postgres schema. MAS and Synapse ship and manage their own schemas.

## Decision

We will keep unset's schema, migrations, database roles and clients in packages/db, and reach the database only through
Drizzle, in one style, on Bun's SQL driver. We will use one driver and two logins: one for unset's own tables, and one
for Better Auth, whose tables sit in their own schema named auth. We will run one Postgres server with three separate
databases: unset, mas and synapse. MAS and Synapse manage their own.

## Exceptions

A query Drizzle can't express uses Drizzle's raw SQL helper, with a comment. Grants Drizzle can't express stay as SQL.

## Consequences

One place to look for any table or role. Code written against other database clients has to move. Better Auth's login
must be allowed to create the auth schema, or the schema is created and granted to it first, as Better Auth's docs say.
Better Auth's adapter tests must pass on this driver before it switches, because an earlier test of Bun's driver with
another adapter failed on uuid values. Drizzle's Bun SQL guide installs its 1.0 release candidate, so the version needs
checking when we switch.

## Alternatives considered

Kysely, plain pg, or Bun's SQL client directly: rejected for one documented tool across the repo. One login for
everything: rejected, it gives Better Auth more reach than it needs.

## Sources

- Drizzle, [Bun SQL](https://orm.drizzle.team/docs/connect-bun-sql) and
  [Schemas](https://orm.drizzle.team/docs/schemas): the Bun SQL driver and tables in their own Postgres schema.
- Better Auth, [Drizzle adapter](https://www.better-auth.com/docs/adapters/drizzle) (schemaName "auth") and
  [PostgreSQL](https://www.better-auth.com/docs/adapters/postgresql) (non-default schema and the rights its login
  needs).
