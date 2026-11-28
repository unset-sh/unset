# AGENTS.md: packages/db

Read the [root instructions](../../AGENTS.md) and the [API instructions](../../apps/api/AGENTS.md) for database changes.

## Responsibility

This package owns shared Drizzle schema and database helpers. The API owns its auth schema, migration definitions and migration execution. Do not create a second migration system here.

## Rules

- Use the installed PostgreSQL/Drizzle versions and their official documentation. Keep database details behind the existing adapters and preserve separate application, auth and migrator roles.
- ORM and Kit are pinned to the explicitly approved `1.0.0-rc.6`. Use the official [Drizzle skill](../../.agents/skills/drizzle/SKILL.md) with the pinned CLI and application migration runner. Preserve converted SQL bytes and the original millisecond identities in `legacy-journal.json`; never regenerate applied history. MCP availability does not authorize schema or database writes, and further upgrades need their own scope.
- Use parameterized queries, appropriate constraints and explicit transaction boundaries. A transaction in one system does not make writes to the PDS or OpenFGA atomic.
- Plan schema changes around actual callers, existing data, deployment order and recovery. Follow the API's expand/contract migration procedure; do not run `drizzle-kit push` or `drizzle-kit migrate`.
- Keep schema generation and migration application separate. Destructive changes, irreversible migrations and production data access need explicit approval.
- Use synthetic fixtures. Inspect query plans and indexes when a concrete workload warrants it; never copy production rows or credentials into tests, logs or reports.
- Preserve public/private data boundaries and ownership. Do not expose internal member UUIDs through public contracts.

## Verification

From this folder, `bun run check` runs its TypeScript check. Also run the affected API migration and integration checks described in `apps/api/AGENTS.md`; those require disposable services and must not silently skip when unavailable. Report which checks ran and which could not run.
