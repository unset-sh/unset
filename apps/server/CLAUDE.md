# CLAUDE.md: apps/server

## What this folder is

`apps/server` in `unset-sh/unset` (org-0020): Unset's product operations, service contracts and server
implementation, moved here from `unset-sh/backend` with its history. The repository's own `CLAUDE.md` at the root
says what the workspace holds and its shared rules; these add the server's own.

- **Belongs here:** domains, published service contracts, AppView APIs and indexing, private server adapters,
  migrations, process composition and the server image. Messaging is a capability, not a separate app.
- **Does not belong here:** screens and browser/device integrations (`apps/web`); environment topology and
  rollout orchestration (`unset-sh/deployment`); PDS image customization (`unset-sh/pds`); canonical protocol
  definitions (`unset-sh/lexicons`); reusable automation (`unset-sh/tooling`).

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
  plugin function: web's Eden client reads `api/internal/app.d.ts`, and a factory's generics can widen it to `any`.
- Keep public API contracts, private domain ports and client UI interfaces distinct. Choose the public schema
  format with the first reviewed operation; this foundation does not select one.
- Preserve separate privileged processes, least-privilege database roles and device key custody. A repository
  boundary is not a security boundary. AppView projections must not become the only copy of authoritative state.
- The server owns its migration definitions and image build; deployment owns environment wiring and execution order.
- Better Auth's tables come from Better Auth's generator, never written by hand: when a config or version change
  fails `src/adapters/auth/schema.integration.test.ts`, commit the SQL it prints (what `auth generate` writes) as the
  next migration, qualified with `auth.`, then add our constraints below it. Never run `auth migrate`: it would run as
  `backend_auth`, which may not create, and outside the migrator's lock and checksums.
- Maintain human documentation under `docs/` when it has an audience. Keep AI working notes and review artifacts
  in agent-kit, following organisation rules.

## Commands

From this folder, after `bun install --frozen-lockfile` at the repository root:

```sh
bun run check     # type check, dependency-cruiser boundaries, bun test, contract drift
bun run openapi   # rewrite api/internal/openapi.yaml after changing a route's schema
bun run app-types # rewrite api/internal/app.d.ts, web's Eden type (`@unset-sh/server/app`), after the same change
bun run migrate   # apply the migrations as `migrator` (PG_* settings, PG_PASSWORD_FILE)
```

The image is built from the repository root: `docker build -f apps/server/Dockerfile .` (the server by default,
`src/adapters/postgres/migrate-cli.ts` for migrations). `Dockerfile.dockerignore` beside it limits the context.

The Postgres tests run against a real server and fail, never skip, without one: set `PGHOST`, `PGUSER` (a
superuser) and, if needed, `PGPORT` and `PGPASSWORD` for a disposable Postgres (`docker compose up -d postgres` at
the root). CI gets one from tooling's check.

The internal API's route schemas are its contract; commit the regenerated `api/internal/openapi.yaml` and
`api/internal/app.d.ts` with the route. That file is the package's only export (`./app`, types only), so web
reads the routes' types and never loads server code. The root's ESLint and `bun fmt` lint and format this folder.
