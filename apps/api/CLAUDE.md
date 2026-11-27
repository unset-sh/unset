# CLAUDE.md: apps/api

## What this folder is

`apps/api` in `unset-sh/unset` (org-0020): Unset's product operations, service contracts and server
implementation, moved here from `unset-sh/backend` with its history. The repository's own `CLAUDE.md` at the root
says what the workspace holds and its shared rules; these add the server's own.

- **Belongs here:** domains, published service contracts, AppView APIs and indexing, private server adapters,
  migrations, process composition and the server image. Messaging is a capability, not a separate app.
- **Does not belong here:** screens and browser/device integrations (`apps/web`); environment topology and
  rollout orchestration (`unset-sh/deployment`); PDS image customization (`unset-sh/pds`); the `sh.unset.*`
  lexicons (`packages/lexicons`); reusable automation (`unset-sh/tooling`).

## Rules

- The original `Undefined6799/unset` stays read-only. Alex, 2026-11-23: reuse its code wherever it fits rather
  than reinvent it ("the idea is to reuse as much code as possible while doing that migration"). Copy the
  files and tests a change needs, change only what the move requires in a separate commit, cite the source
  path and commit, and note weak spots in agent-kit. Never copy a security weakness or retire a security control.
- Model product capabilities first. Keep provider types and errors inside adapters; domain imports must not
  depend on server frameworks or infrastructure. Wire known dependencies explicitly in each process.
- HTTP routes live by feature in `src/modules/<feature>/`: `index.ts` the Elysia controller, `model.ts` its schemas,
  `service.ts` the port it calls (no Elysia). Domains and adapters stay where they are; `src/server/internal-api.ts`
  adds the shared hooks and mounts each module. A new route group is a new module listed in `ROUTE_ACCESS`.
- Write each Elysia route group as one plain `new Elysia({ name })` chain, not built by a generic factory or
  plugin function: web's Eden client reads `internal/app.d.ts`, and a factory's generics can widen it to `any`.
- Keep public API contracts, private domain ports and client UI interfaces distinct. Choose the public schema
  format with the first reviewed operation; this foundation does not select one.
- Preserve separate privileged processes, least-privilege database roles and device key custody. A repository
  boundary is not a security boundary. AppView projections must not become the only copy of authoritative state.
- The API owns its expired OAuth state housekeeping, using its existing database role at startup and hourly.
  Alex accepted this narrow worker-rule exception on 2026-11-27: deletion pauses with the API; expired state stays
  invalid and startup catches up. Keep independently operated background workloads in `apps/worker`.
- The server owns its migration definitions and image build; deployment owns environment wiring and execution order.
- Better Auth runs on its Drizzle adapter. `src/adapters/auth/schema.ts` is written by Better Auth's CLI
  (`bun run auth:generate`), never by hand; `bun run auth:check` (`auth check schema`, in `bun run check`) fails when
  the configuration needs a schema it does not have.
- Migrations are Drizzle Kit's (Alex, 2026-11-25): change a Drizzle schema, then `bun run db:generate --name <what>`
  writes the SQL and its snapshot into `src/adapters/postgres/migrations/`; `--custom` gives an empty file for what a
  schema cannot say (roles, grants, domains, checks). Each file starts with `-- phase: expand` or `-- phase: contract`
  and passes `sql-lint.ts`. `bun run db:check` fails when a schema has no migration. `migrate.ts` applies them with
  drizzle-orm's `migrate()` under our lock and checks; never run `drizzle-kit migrate` or `push`.
- Maintain human documentation under `docs/` when it has an audience. Keep AI working notes and review artifacts
  in agent-kit, following organisation rules.

## Commands

From this folder, after `bun install --frozen-lockfile` at the repository root:

```sh
bun run check     # type check, dependency-cruiser boundaries, bun test, Eden type drift
bun run app-types # rewrite internal/app.d.ts, web's Eden type (`@unset-sh/api/app`), after a route schema change
bun run migrate   # apply the migrations as `migrator` (PG_* settings, PG_PASSWORD_FILE)
bun run db:generate --name <what> # write the migration for a Drizzle schema change
```

The image is built from the repository root: `docker build -f apps/api/Dockerfile .` (the server by default,
`src/adapters/postgres/migrate-cli.ts` for migrations). `Dockerfile.dockerignore` beside it limits the context.

The Postgres tests run against a real server and fail, never skip, without one: set `PGHOST`, `PGUSER` (a
superuser) and, if needed, `PGPORT` and `PGPASSWORD` for a disposable Postgres (`docker compose up -d postgres` at
the root). CI gets one from tooling's check.

The internal API's route schemas are its contract. The official `@elysia/openapi` plugin serves `/openapi`
and `/openapi/json` on the existing internal listener; do not commit an OpenAPI snapshot. Alex approved this
on 2026-11-27, superseding the YAML requirement in the pinned org-0015/org-0017 records
([org-0024](https://github.com/unset-sh/agent-kit/blob/main/skills/org-decisions/records/org-0024-runtime-openapi-documentation.md)).
Keep the live contract tests and commit the regenerated `internal/app.d.ts` with route changes. That file is the
package's only export (`./app`, types only), so web reads the routes' types and never loads server code.
The root's ESLint and `bun fmt` lint and format this folder.
