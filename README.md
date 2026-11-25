# Unset

The Unset product in one Bun workspace: its apps under `apps/` and the packages they share under `packages/`.
Environments live in [unset-sh/deployment](https://github.com/unset-sh/deployment); the map of every repository is
[MAP.md](https://github.com/unset-sh/.github/blob/main/MAP.md).

| Folder               | What it is                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------- |
| `apps/web`           | The SvelteKit web app: screens, server rendering, web sessions, and its image                     |
| `apps/server`        | The Elysia server: product operations, the internal API web calls, sign-in, migrations, its image |
| `packages/access`    | Who may do what: the OpenFGA model (`model/*.fga`), its tests, and the `may()` port the apps ask  |
| `packages/lexicons`  | The `sh.unset.*` lexicons, edited here, and the validators generated from them                    |
| `packages/brand`     | `@unset-sh/brand`: tokens, fonts, icons and the mark (still published from `unset-sh/brand`)      |
| `packages/rendering` | `@unset-sh/rendering`: preview images drawn from data (still published from `unset-sh/rendering`) |

The apps, brand and rendering came in with their history from their old repositories, which stay as they are
until Alex archives them. `apps/worker` (background jobs) and `packages/db` (the database schema) are planned and arrive with their
first code.

## Working here

```sh
bun install
docker compose up -d           # a local OpenFGA and Postgres for the tests
bun run check
```

`bun run check` runs `bun fmt --check`, ESLint, the boundary rules, each workspace's type check, `bun test` from
the root and the agent-kit copy check. CI runs the same command.

Licensed under the GNU Affero General Public License v3.0 only. Copyright (c) 2026 Alex (Undefined6799).
