# Shared database package

Apply the [root instructions](../../AGENTS.md). This package owns the schema (the app's in
`src/schema.ts`, Better Auth's in `src/auth-schema.ts`), the Drizzle Kit config, `db:generate`, the `db:check` drift
check, the migration files in `migrations/`, and `bun run migrate` (`src/migrate-cli.ts`), the one command that applies
them. The [API](../../apps/api/AGENTS.md) owns Better Auth's configuration, and its image carries the command.

Use `data-engineer` for delegated schema, query or migration-mechanics work. Coordinate files shared
with the API through the [specialist guide](../../.agents/specialists/README.md).

## Task routing

| When                                                                      | Read                                                                                 | Tools when needed                                                                                  |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| Reading or changing Drizzle schema, queries or migration tooling          | [drizzle](../../.agents/skills/drizzle/SKILL.md)                                     | `drizzle` MCP check/export in the drizzle profile; API generation/drift scripts own migrations.    |
| Reviewing PostgreSQL constraints, indexes, plans, transactions or pooling | [postgresql-best-practices](../../.agents/skills/postgresql-best-practices/SKILL.md) | `postgres-mcp` with the local read-only database profile; explicit disposable query/plan fixtures. |
| Changing stored-data ownership or cross-system consistency                | [unset-architecture-review](../../.agents/skills/unset-architecture-review/SKILL.md) | Graphify/Serena for callers and projections; OpenFGA tests when permission relationships change.   |

## Local rules

- Preserve separate application, auth and migrator roles and existing adapter boundaries.
- ORM/Kit stay on the root's pinned release candidate. Preserve applied SQL bytes and the original millisecond identities in `legacy-journal.json`; further upgrades need their own scope.
- Follow the [migration workflow](../../apps/api/docs/drizzle-migrations.md): generate and review separately from applying through `bun run migrate`. Never use `drizzle-kit push` or `drizzle-kit migrate`, or introduce another migration system here.
- Use parameterized queries, constraints and explicit transactions. A database transaction does not make PDS or OpenFGA (until N13) writes atomic.
- Plan around actual callers, existing data, deployment order and recovery. Destructive changes, irreversible migrations and production data access require explicit approval; MCP availability grants none.
- Use synthetic fixtures and concrete workloads for plan/index analysis. Preserve public/private ownership and keep internal member UUIDs out of public contracts.

## Completion checks

Run `bun run check`, `bun test packages/db` (from the root, with a disposable Postgres) and `bun run db:check` here, then the affected API migration/integration checks linked above.
Use explicitly selected disposable services; tests fail rather than skip when unavailable. Report executed checks and gaps.
