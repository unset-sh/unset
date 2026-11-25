# server

Unset's server (`@unset-sh/server`): product operations, domain rules, the internal API web calls, sign-in, the
database migrations and the server image. It runs on Bun with [Elysia](https://elysiajs.com), in the
[unset monorepo](../../README.md).

**Status: first slice.** A member signs in with their AT Protocol account (through Better Auth, with mutual TLS
between web and the server outside dev and test), reads and edits their `sh.unset.profile` record, and signs out.
Authorization goes through `may()` in [`packages/access`](../../packages/access) against OpenFGA. More of
[Undefined6799/unset](https://github.com/Undefined6799/unset), which stays read-only, moves in step by step.

## Layout

| Folder                   | What it holds                                                                                     |
| ------------------------ | ------------------------------------------------------------------------------------------------- |
| `src/domains/`           | Product rules (identity, profile, access) with the ports they need; no framework, SDK or I/O      |
| `src/modules/<feature>/` | One route group each: `index.ts` (the controller), `model.ts` (its schemas), `service.ts` (ports) |
| `src/server/`            | The HTTP shell: the composition of every module, the origin gate, problem documents, the listener |
| `src/adapters/`          | Technology behind the ports: AT Protocol OAuth, Better Auth, Postgres, OpenFGA, sealing, egress   |
| `src/shared/`            | Configuration loading and the log, which every layer uses                                         |
| `api/internal/`          | The generated contract: `openapi.yaml` and `app.d.ts`, the type web's Eden client reads           |

Domains import nothing from adapters, modules or the server; each vendor SDK is imported from one place only.
`.dependency-cruiser.cjs` holds both rules and `scripts/boundaries.test.ts` proves them.

## Contracts and consumers

[`apps/web`](../web) is the only caller today. It imports the `App` type from `@unset-sh/server/app` (the generated
`api/internal/app.d.ts`, types only) and calls the server over a private network, forwarding the member's session.
The browser never calls the server. Route names, errors and status codes follow
[docs/api-conventions.md](docs/api-conventions.md). The [lexicons repository](https://github.com/unset-sh/lexicons)
is the authority for `sh.unset.*`; the server reads them through `@unset-sh/lexicons`.

[Deployment](https://github.com/unset-sh/deployment) selects and runs the image; the server defines its own
migrations and builds its own image from the [`Dockerfile`](Dockerfile): one image for the server and the one-shot
migration, with no secret in it.

## Working here

The commands are in [CLAUDE.md](CLAUDE.md#commands). `bun run check` runs the type check, the module boundaries,
the tests (Postgres and OpenFGA from the root's `docker compose up -d`) and the contract drift checks.

## Licence

Copyright (c) 2026 Alex (Undefined6799). First-party work is [AGPL-3.0-only](../../LICENSE). Outside code
contributions are not accepted for now. Third-party work keeps its own licence.
