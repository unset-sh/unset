# CLAUDE.md: unset-sh/unset

Before implementing or reviewing code, read and follow [Code Review Rules in AGENTS.md](AGENTS.md#code-review-rules), including
the pinned Pragmatic Programmer skill and relevant playbooks. AGENTS.md is the shared review standard for all agents.

## Where this repository fits

This is `unset-sh/unset`: the Unset product, its apps and the packages they share, in one Bun workspace
(agent-kit org-0020).

- **Belongs here:** `apps/web` (SvelteKit: screens, SSR, web sessions), `apps/api` (Elysia: product operations,
  its API groups, Better Auth, migrations, expired OAuth state housekeeping), `apps/worker` (other background jobs,
  planned), later `apps/mobile`; and
  `packages/*` that two of them use: `access` (the OpenFGA model and `may()`), `db` (the app schema and Drizzle helpers), `brand` (still published),
  `rendering`, `lexicons` (the `sh.unset.*` schemas, edited here, and their generated code). Each app's image build.
  `deploy/` (org-0023): each service's compose file under `services/<name>/`, each environment under
  `environments/<env>/`, with secret references only, never secret values.
- **Does not belong here:** the PDS image
  (`unset-sh/pds`); shared CI and release automation (`unset-sh/tooling`);
  assistant rules (`unset-sh/agent-kit`).
- **Uses:** `unset-sh/tooling` for CI at full commits; `unset-sh/agent-kit` as the copy under `.claude/`.
  **Used by:** `deploy/`, which selects each app's image by digest.
- **Licence:** follows the organisation rule (AGPL-3.0-only); a package moved in keeps its own licence lines.

The map of every unset.sh repository is <https://github.com/unset-sh/.github/blob/main/MAP.md>. Read it before
moving work between repositories or starting work that might belong elsewhere.

**Keep the map current.** When a change here adds, removes or moves a responsibility, changes what this
repository uses or ships, or renames or archives it, open a pull request on `unset-sh/.github` that updates
`repos.json` (run `bun run map` there) and update this section to match.

## Rules

- Expired OAuth state cleanup runs in the API at startup and hourly using Bun's native cron. This is the narrow
  housekeeping exception to worker ownership accepted by Alex on 2026-11-27: cleanup may pause while the API is
  down and catch up at startup. Other background workloads retain their worker boundary.

- Each app keeps the layout its own tool makes (`bunx sv create`, `bun create elysia` with Elysia's
  `src/modules/<feature>/{index,service,model}.ts`). Where the tools' docs disagree, follow Bun's (Alex,
  2026-11-24). A folder appears with its first file.
- Each vendor SDK is listed only by the package or app that wraps it, and imported only from that folder:
  `@openfga/*` in `packages/access/src/openfga/`. Bun's isolated install refuses anything a workspace does not list;
  `.dependency-cruiser.cjs` names the rest. Keep it green; a new vendor comes with its folder and rule.
- Versions are exact, shared ones in the root `catalog`. No lifecycle scripts, 7-day release age (`bunfig.toml`).
- Tests run from the root with `bun test`. A test that needs Postgres, OpenFGA, Valkey or RustFS fails, never skips, without it.
  Locally `docker compose up -d`; CI starts the same images.
- `packages/brand` keeps its own checks; the root's `bun fmt` and ESLint skip it. Type-aware ESLint rules are off in
  `apps/api`, `apps/web` and `packages/rendering` until each folder's own pull request turns them on.
- The authorization model is `packages/access/model/*.fga`, tested by `tests.fga.yaml`; no generated JSON is
  committed. Every check goes through `may()`, which never allows when OpenFGA cannot answer (org-0022).
- Code moves in from web, backend, rendering and brand with its history (org-0020); never copy a file across
  by hand. The old repositories stay as they are until Alex archives them.
- `packages/rendering` and `packages/brand` are still published from their old repositories until their release
  moves here; that needs Alex's release environment. Do not add a publish workflow here without him.
- `deploy/` starts clean (org-0023): nothing comes from `unset-sh/deployment` except by a reviewed copy that cites it.
  Images by digest. An environment names secret files and never holds a value; staging and production secrets
  are Alex's to place by hand. Changes under `deploy/environments/staging/` and `production/` need Alex's review.
- Formatting is `bun fmt` (`bun run format`); linting is ESLint from `sv add eslint`, at the root. Never name a
  script `fmt`: it would replace `bun fmt`.

## Commands

```sh
bun install
docker compose up -d           # OpenFGA, Postgres, Valkey and RustFS for the tests (PGHOST=127.0.0.1 PGUSER=postgres PGPASSWORD=local-only
                               # VALKEY_URL=redis://127.0.0.1:6379 VALKEY_PASSWORD=local-only-valkey-password-for-tests
                               # and the S3_* variables compose.yaml lists)
bun run check                  # format, lint, boundaries, each workspace's check, every test, the kit copy
```
