# Unset

The Unset product in one Bun workspace: its apps under `apps/` and the packages they share under `packages/`.
Environments live in [unset-sh/deployment](https://github.com/unset-sh/deployment); the map of every repository is
[MAP.md](https://github.com/unset-sh/.github/blob/main/MAP.md).

| Folder            | What it is                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------ |
| `packages/access` | Who may do what: the OpenFGA model (`model/*.fga`), its tests, and the `may()` port the apps ask |

The apps move in with their history next: `apps/web` from `unset-sh/web`, `apps/server` from `unset-sh/backend`,
then `packages/brand` and `packages/rendering`.

## Working here

```sh
bun install
docker compose up -d           # a local OpenFGA and Postgres for the tests
bun run check
```

`bun run check` runs `bun fmt --check`, ESLint, the boundary rules, each workspace's type check, `bun test` from
the root and the agent-kit copy check. CI runs the same command.

Licensed under the GNU Affero General Public License v3.0 only. Copyright (c) 2026 Alex (Undefined6799).
