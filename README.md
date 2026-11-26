# Unset

The Unset product in one Bun workspace: its apps under `apps/` and the packages they share under `packages/`.
The short map of the stack is [docs/README.md](docs/README.md). How the stack runs is in
[deploy/](deploy/README.md); the map of every repository is
[MAP.md](https://github.com/unset-sh/.github/blob/main/MAP.md).

## Where it fits

| Folder               | What it owns                                                                                           |
| -------------------- | ------------------------------------------------------------------------------------------------------ |
| `apps/web`           | The SvelteKit application: routes, server rendering, screens, web sessions and the web image           |
| `apps/api`           | Product operations, the internal API, domain rules, database migrations and the server image           |
| `packages/access`    | Who may do what: the OpenFGA model and the `may()` port the apps ask                                   |
| `packages/db`        | The `app` schema's tables and the Drizzle helpers the apps query Postgres with                         |
| `packages/lexicons`  | The `sh.unset.*` schemas and the code generated from them                                              |
| `packages/brand`     | The visual contract, CSS tokens, fonts, mark and icons. The old repository still publishes the package |
| `packages/rendering` | Preview images drawn from supplied data. The old repository still publishes the package                |
| `deploy`             | How the stack runs: one folder per service, one per environment (org-0023)                             |

`apps/web` calls `apps/api` over the internal API. It does not import the server's database or domain code.
The server asks `packages/access` before it acts, and reads protocol records through `packages/lexicons`.

The apps, brand and rendering came in with their history from their old repositories, which stay as they are
until Alex archives them.

## How the stack is used

Versions below are the ones in the workspace manifests. Each row names the official documentation this tree follows.

| Piece        | Version                   | Where                                        | Documentation                                                                                                                        |
| ------------ | ------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Bun          | 1.4.4 (`.bun-version`)    | The runtime, the install and `bun test`      | [Workspaces](https://bun.com/docs/pm/workspaces), [test runner](https://bun.com/docs/test), [SQL](https://bun.com/docs/runtime/sql)  |
| TypeScript   | 6.0.3 and 7.0.2           | See below                                    | [SvelteKit 3 migration](https://svelte.dev/docs/kit/migrating-to-sveltekit-3) requires TypeScript 6 or newer                         |
| Svelte       | 5.57.3                    | `apps/web` screens, runes such as `$props()` | SvelteKit 3 requires Svelte 5.57.1 or newer                                                                                          |
| SvelteKit    | 3.2.0                     | `apps/web`                                   | [Migration](https://svelte.dev/docs/kit/migrating-to-sveltekit-3), [`sveltekit()`](https://svelte.dev/docs/kit/@sveltejs-kit-vite)   |
| adapter-node | 6.0.2                     | `apps/web/server.ts`                         | [Custom server](https://svelte.dev/docs/kit/adapter-node)                                                                            |
| Vite         | 8.3.8                     | `apps/web/vite.config.ts`                    | Bundled with SvelteKit 3 (Vite 8 or newer)                                                                                           |
| Tailwind CSS | 4.3.5                     | `apps/web/src/app.css`                       | [Vite plugin](https://tailwindcss.com/docs/installation/using-vite)                                                                  |
| Vitest       | 5.1.0                     | `apps/web` tests                             | Run with `bunx --bun vitest`; the root `bun test` also loads a file that imports `vitest` ([`--globals`](https://bun.com/docs/test)) |
| Elysia       | 1.4.32                    | `apps/api/src/modules/`                      | [Feature layout](https://elysiajs.com/essential/best-practice.html)                                                                  |
| Eden Treaty  | 1.4.10                    | `apps/web` calls the internal API            | Generated type in `apps/api/internal/app.d.ts`                                                                                       |
| Better Auth  | 1.7.25                    | `apps/api/src/adapters/auth/`                | Called through `auth.api`, with the bearer plugin                                                                                    |
| OpenFGA      | server v1.22.1, SDK 0.9.8 | `packages/access` and `compose.yaml`         | Checks go through `may()`                                                                                                            |
| Postgres     | 18                        | `compose.yaml`, server migrations and tests  | Tests only; environments are in `deploy/`                                                                                            |

**Bun** is one install for the workspace. The root `package.json` lists `apps/*` and `packages/*`, and a catalog for the versions those packages share. `bunfig.toml` pins exact versions, skips lifecycle scripts, uses the isolated linker, and waits seven days before taking a third-party release. A workspace depends on another with `workspace:*`.

**TypeScript** is split on purpose. `apps/web` keeps 6.0.3 because SvelteKit and `svelte-check` load that compiler API. The web type check itself is TypeScript 7, through `svelte-check --tsgo` and `@typescript/native`. `apps/api` and `packages/rendering` type-check with 7.0.2. The catalog copy, used by `packages/access` and `packages/lexicons`, is 6.0.3.

**SvelteKit 3** takes its configuration from the `sveltekit()` plugin in `apps/web/vite.config.ts`. There is no `svelte.config.js`; SvelteKit 3 refuses that file. Shared code is imported as `#lib`, declared under `imports` in `apps/web/package.json`, with the file extension on each import. The production process is adapter-node's custom server: `apps/web/server.ts` imports the built `handler`, sets `ORIGIN` and `BODY_SIZE_LIMIT` (the variables the handler reads), and does its own listen and drain on `node:http`.

**Tailwind 4** is the Vite plugin plus `@import "tailwindcss"` in `apps/web/src/app.css`. Colours and fonts come from `@unset-sh/brand` stylesheets imported beside it. UI components are shadcn-svelte copies pinned in `apps/web/src/lib/components/ui/source.json`.

**Elysia** routes live one feature to a folder: `index.ts` is the controller (`new Elysia({ name })`), `model.ts` is the schema, and `service.ts` is the port the controller calls and does not import Elysia. `src/server/internal-api.ts` mounts those groups and turns every refusal into a problem document. Each group is a function that receives its ports and returns one chain, so the Eden type web reads stays specific to those routes.

**Two Postgres clients.** Product queries use Bun's `SQL` client (`apps/api/src/adapters/postgres/pool.ts`). The constructor is given the adapter and the connection fields, which [take precedence over `PG*` and `DATABASE_URL`](https://bun.com/docs/runtime/sql). Better Auth's tables use a separate `pg` pool, also through Drizzle, logged in as its own role (`apps/api/src/adapters/auth/database.ts`). Better Auth's HTTP handler is not mounted; the internal routes call `auth.api`.

**OpenFGA** is the only authorizer. `packages/access` defines `may()` and hides the SDK in `src/openfga/`. A check that does not answer is `unavailable`, and the caller refuses. `compose.yaml` runs OpenFGA v1.22.1 and Postgres 18 on localhost for development and tests.

**Lexicons** are generated with `@atproto/lex-builder` into `packages/lexicons`. The server is the only app that imports that package. AT Protocol OAuth and the member's PDS are adapters under `apps/api/src/adapters/atproto/`.

**Rendering** draws with `@takumi-rs/core` 2.22.1. Only `packages/rendering/src/render.ts` imports it. A render takes the data it was given and does not fetch. Both web and rendering use the workspace brand, `packages/brand` at 0.1.1.

## Working here

```sh
bun install
docker compose up -d           # a local OpenFGA and Postgres for the tests
bun run check
```

`bun run check` runs `bun fmt --check`, ESLint, the boundary rules, each workspace's type check, `bun test` from
the root and the agent-kit copy check. CI runs those checks by folder. A pull request always runs the root
checks, and a workspace's own check and tests when that folder or a folder it depends on changed. A push to
`staging` or `main` runs every workspace.

Postgres tests fail, rather than skip, when Postgres is absent. From the repository root, after `docker compose up -d`:
`PGHOST=127.0.0.1`, `PGUSER=postgres`, `PGPASSWORD=local-only`.

Guides for the two apps: [running the web process](apps/web/docs/site/running.md) and
[how the server's routes answer](apps/api/docs/api-conventions.md). Four folders keep a `CLAUDE.md` of their own,
with that folder's ownership and commands: `apps/api`, `apps/web`, `packages/brand` and `packages/rendering`.
`packages/access` and `packages/db` keep their commands in `package.json`. `packages/lexicons` keeps them in
[its README](packages/lexicons/README.md) and `package.json`. [deploy/README.md](deploy/README.md) has the commands
for `deploy`.

Licensed under the GNU Affero General Public License v3.0 only. Copyright (c) 2026 Alex (Undefined6799).
