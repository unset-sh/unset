# server

Unset's product server: domain rules, the internal API, database migrations and the server image. This folder is
`apps/api` in [unset-sh/unset](https://github.com/unset-sh/unset).

The process serves health, AT Protocol sign-in, the caller's session and the caller's profile. Web is the only
caller, on the private network. Further operations still move across from
[Undefined6799/unset](https://github.com/Undefined6799/unset), which stays read-only.

## Responsibility

The server is the product's operations, shared by web and future clients. Private implementations stay behind
ports. `src/main.ts` is the composition root: it builds each dependency once and hands it to the server.

| Belongs here                                                    | Boundary                                                 |
| --------------------------------------------------------------- | -------------------------------------------------------- |
| Product domains and operations, including identity and profiles | Product concepts, authorization and observable results   |
| The internal service contract and its drift checks              | Operations web can call; web does not import this folder |
| AT Protocol, Postgres, OpenFGA and other server adapters        | Technology details behind domain-owned ports             |
| Process entry, database migrations and the server image         | Explicit composition, separate roles and credentials     |

Product queries use Bun's `SQL` client. Better Auth's tables use a separate `pg` pool through Drizzle, as the role
`backend_auth`. Who may do what goes through `@unset-sh/access` (`may()`). Protocol records are validated with
`@unset-sh/lexicons`.

HTTP routes live in `src/modules/<feature>/`: `index.ts` is the Elysia controller, `model.ts` its schemas,
`service.ts` the port it calls. `src/server/internal-api.ts` mounts them. The route schemas are the contract;
`api/internal/openapi.yaml` and `api/internal/app.d.ts` are generated from them; web imports the second as
`@unset-sh/api/app`, types only. Naming, status codes and the
Better Auth wrappers are in [docs/api-conventions.md](docs/api-conventions.md).

## Working here

From the repository root, `bun install`. Then, in this folder:

```sh
bun run check     # type check, dependency-cruiser boundaries, bun test, contract drift
bun run openapi   # rewrite api/internal/openapi.yaml after changing a route's schema
bun run app-types # rewrite api/internal/app.d.ts, web's Eden type, after the same change
bun run migrate   # apply the migrations as migrator (Drizzle's migrate(), under our lock and checks)
bun run db:generate --name <what> # write the migration for a Drizzle schema change (Drizzle Kit)
bun run auth:generate # rewrite src/adapters/auth/schema.ts with Better Auth's CLI; auth:check verifies it
```

Postgres tests need a server and fail without one. From the repository root, `docker compose up -d`, then
`PGHOST=127.0.0.1`, `PGUSER=postgres` and `PGPASSWORD=local-only`.

The image is built from the repository root: `docker build -f apps/api/Dockerfile .`.

Read [CLAUDE.md](CLAUDE.md) before changing a boundary. The root [README](../../README.md) lists the rest of the
workspace.

## Licence

Copyright (c) 2026 Alex (Undefined6799). First-party work is [AGPL-3.0-only](../../LICENSE). Outside code
contributions are not accepted for now. Third-party work keeps its own licence.
