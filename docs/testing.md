# Running the tests

The rules every test follows, T1 to T35, are in [rules/testing.md](rules/testing.md). This page says how to run them.
What it says of the indexer holds until its row lands
([what changes, and when](current-status.md#rules-that-are-changing)).

`bun run test` at the repository root runs every test suite. Plain `bun test` runs only the Bun suites and stops with
an error for any test whose service is not running. `bun run check` calls `bun run test --strict`.

## Where a test lives

- `*.test.ts` sits beside the code it tests; the API's route tests sit in the route's module, `modules/<area>/index.test.ts` or `routes.test.ts`.
- `*.integration.test.ts` marks a test that needs a service (see the table below).
- `test/` holds only suites that cross services, such as Chat's against Synapse.
- `apps/web/e2e` holds the browser tests.

Test support that several files share lives in a folder beside the code: the API's fakes are in
`apps/api/src/app-tests/test-deps/`, and Rendering's test pictures in `packages/rendering/src/test-pictures.ts`.

`bun run test` runs `bun run generate` and web's build, then, in order:

1. `bun test` across every workspace and the root `scripts/`.
2. Web's Vitest suite (`bun run --filter @unset-sh/web test`), which Bun's runner cannot run because Vite compiles the
   `.svelte` files. Vitest runs on Node ([Vitest guide](https://vitest.dev/guide/)); `bun run` only starts it. Component
   tests are named `*.svelte.test.ts` and run in the `client` project: jsdom, rendered with
   [Testing Library](https://testing-library.com/docs/svelte-testing-library/intro/), so they can click and type, as
   [Svelte's testing docs](https://svelte.dev/docs/svelte/testing#Unit-and-component-tests-with-Vitest-Component-testing)
   show. Every other web test runs in the `server` project on Node.
3. Web's tests that need Bun's runtime APIs (Bun's Redis client, `fetch` with `tls`, `Bun.file`), named
   `*.bun.test.ts`, with `bun test` (`bun run --filter @unset-sh/web test:bun`). Vitest skips them.
4. The Python tests under `.agents/tools/` (`python3 <file>`), and the Node tests there (`node --test <file>`) when the
   pinned runtime in `.agents/tools/.runtime/node` is installed (`.agents/tools/README.md`).

A suite that needs a service runs only when that service is available: its environment variables are set. The rest are listed under `NOT RUN` in the summary with the command that starts the service. `--strict` turns
any `NOT RUN` into a failing exit code, so a run that skipped a service cannot pass for a full one. Not every
`NOT RUN` line is a service: the Node tests in `.agents/tools/` appear there too until the runtime is installed.

Build first. `bun run generate` at the root runs every workspace's `generate` script, which writes what another
workspace reads: lexicons' `src/gen/` and `types/`, brand's, rendering's and ui's `dist/`, the API's
`dist/` (type declarations only) and web's `.svelte-kit/`, none of them committed. Bun orders the scripts by the dependencies in each
`package.json` (`scripts/build-order.test.ts`). `bun run build` compiles every workspace that builds.

Web's `check`, `typecheck`, `test` and `test:bun` each prepare a clean checkout: they generate what web depends on, and
`test` also builds the server some tests read. Their `:prepared` forms skip that, for CI and `bun run test`, which have
done it. Run `bun run --filter @unset-sh/web check` by itself, not beside other workspaces' checks: it regenerates what
they read. Other workspaces need `bun run generate` first, or their tests fail rather than skip.

## Random order

Every suite runs its tests in random order: `randomize = true` in `bunfig.toml` for `bun test` from the root, the
`--randomize` flag in each workspace's own `bun test` scripts (Bun reads `bunfig.toml` only from the folder it runs
in), and `sequence.shuffle` in web's Vitest config. `scripts/test-order.test.ts` fails if one of them goes. A test sets
up everything it needs and never relies on one before it: Postgres tests empty their database before each test
(`empty` in `packages/db/src/test-database.ts`, which truncates every table outside the `drizzle`
schema, so rows a migration seeds go too; no migration seeds any today), and a fake's state goes back to its start in
`beforeEach`. Chat's end-to-end suites against Synapse follow two members through steps that build on each other, so
each such run is one test: `story` in `apps/chat/test/story.ts` runs its steps in the order written. A failure prints
the order's seed: `bun test --randomize --seed=<seed> <file>` or, for web,
`vitest run --sequence.shuffle --sequence.seed=<seed> <file>` replays it.

## Coverage

Each workspace's tests run with coverage in CI and write `coverage/lcov.info` in that workspace: the apps' `test`
scripts pass `--coverage`, the packages' jobs run `bun test --coverage --coverage-dir packages/<name>/coverage
packages/<name>`, and web's Vitest writes it through `@vitest/coverage-v8`. `bun scripts/coverage-floor.ts <workspace>`
then totals the lines of that workspace's own files and fails below its `coverageFloor` in
`.github/ci-workspaces.json`. Floors are the measured
coverage rounded down to 5%; raise one when the tests do. Generated lexicon code and test files are not counted.

## Full-stack run

`.github/workflows/full-stack.yml` runs what the root suites cannot: web's Playwright projects (`chat`, `no-js`,
`iphone`, `pixel`) and the real-PDS checks (space copy, spaces, PDS contract, two creates at one key, bookmarks), against
`deploy/environments/chatbrowser` on the images published for the commit (a run started by hand on another branch builds
its own), and, in a second job, the Synapse suites (`./apps/chat-server-policy/test` and `./apps/chat/test`), so they run even
when nothing in chat changed. A job of its own runs `bun run check:communities` on a real group host. The job `members` runs these on real PDS, each as a step of its own:

| Command                                        | What it runs                                                                                                                                                                                                |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run with:pds bun run check:fence`         | The fence, moving a card (`card-move.check.ts`), a picture near the largest size (`large-pictures.integration.test.ts`), what a sign-in may do, a space another app opened, a second sign-in and page turns |
| `bun run with:pds bun run check:pds-away`      | Fewer people chosen, or a deletion, while the PDS is stopped                                                                                                                                                |
| `bun run check:removals`                       | Ended access, with a PDS stopped or a process killed                                                                                                                                                        |
| `bun run with:pds bun run check:relationships` | Friend requests, blocks and lost notices                                                                                                                                                                    |
| `bun run check:audiences`                      | Who may see what on a page                                                                                                                                                                                  |
| `bun run check:reports`                        | Reports in unset's own name, on a real Ozone                                                                                                                                                                |
| `bun run check:page-reads`                     | How often one visit asks a PDS and Postgres                                                                                                                                                                 |
| `bun run check:plugins`                        | The Hello plugin's whole life, from approval to removal                                                                                                                                                     |

It runs on every push to `staging`, nightly at 04:41 UTC and by hand (`workflow_dispatch`), never on pull requests,
by Alex's decision. Its job `web-and-api` is the one that pull requests run as well, through `ci.yml`.

The job summary has a table per Playwright project (passed, expected failures, failed, flaky, skipped, did not run)
with the names of tests that failed, were flaky or did not run; `scripts/playwright-summary.ts` writes it from
Playwright's JSON report. The `non-chat-browser` job passes only when every project other than `chat`, including any
added later, ran at least one test with none failed or left unrun and no error happened outside a test, so a failing
chat test does not hide them. It adds no leniency: the run, which promotion reads
(`.github/scripts/require-full-stack-green.sh`), fails when any job fails.

A failed run keeps the Playwright results and the stack's logs as the `full-stack-results` artifact for
7 days. How to run the same steps locally: [deploy/README.md](../deploy/README.md#run-the-real-pds-check) and
[Web end-to-end projects](#web-end-to-end-projects).

## Web end-to-end projects

`bun run e2e` (Playwright, `apps/web/e2e/`) runs four projects against `deploy/environments/chatbrowser` after its
`up.sh`:

- `chat`: the chat browser test.
- `no-js` (`e2e/no-js/`): the visitor's page at the root, sign-in, pictures and the safety menu with JavaScript off.
- `iphone` (WebKit) and `pixel` (Chromium) (`e2e/phone/`): sign-in and setup, a text card, the card editor, a community
  and the Messages box on a phone. The missing finger drag for text-card blocks is marked `test.fail`.

`bun run e2e:built-web` (`e2e/built-web/`, a Playwright configuration of its own) needs no stack: it runs the built web
server with a stand-in API, signs in as two accounts from two tabs of one browser, signs out in one tab while others are
open, cuts the connection as a tab with typed words is shown again, and looks that nothing moves for a member who asked
for less motion and that nothing lies over a button on a card in the page editor. Its passkey test (`passkeys.e2e.ts`)
also needs a Postgres (`PGHOST`, `PGUSER`, as the API's tests do): there Chromium's virtual authenticators answer the
API's own passkey routes, not a stand-in.

`bun run e2e:web-and-api` (`e2e/web-and-api/`, a third Playwright configuration, approved by Alex on 2026-12-24) builds
web and runs ten journeys through the real web server and API, each in a real browser: sign-in, two accounts, two late
answers, sign-out, a card made private, friends, two requests that cross, a report, a changed passkey, and a deletion
that breaks off. `stack.ts` starts a Postgres, a Valkey, a PDS and an Ozone for them, on the images and digests the
environments use, and removes all of it at the end, also when a journey fails. It needs Docker and the Chromium that
Playwright installs, and makes no network. The accounts, passwords and certificate are made for one run, and no name
outside it is found. A journey holds a call at a named point (`hold`) instead of waiting by the clock. It is for faults
between the two servers: what one of them can show alone belongs in its own tests, and there are at most ten.
`.github/workflows/web-and-api.yml` runs it, for a pull request that changes web, the API or a service they run on
(`ci` needs it then), and in the full-stack run.

`--project` picks one. Adding another Playwright suite needs Alex's approval. `.github/workflows/real-phones.yml` opens
staging's signed-out pages nightly in Chrome on an Android emulator and Safari on an iOS Simulator
(`apps/web/e2e/real-phones/`, run with `bun`, not `bun run e2e`); screenshots are its artifacts.

Playwright files end in `.e2e.ts` and Bun's end in `.test.ts`, so neither runner picks up the other's. In CI a stray
`test.only` fails the run. A failed test keeps its trace and is not retried: the chat and phone suites run in serial
mode on accounts set up once, so a retry would replay the whole suite on used accounts (T29 allows one retry, not
required). `scripts/testing-rules.test.ts` checks these settings and that no Bun test retries.

## Which tests need which service

| Service  | Tests                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Turned on by                                                                            | Start                                                                                                                                                                                                                                                                                      |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Postgres | `apps/api/src/main.test.ts` (boot), `apps/api/src/libs/auth/*.integration.test.ts`, `apps/api/src/libs/postgres/*.integration.test.ts`, `apps/api/src/libs/tap/*.integration.test.ts`, `apps/api/src/libs/plugin-sandbox/runner.integration.test.ts`, `apps/api/src/libs/postgres/schema.test.ts`, `apps/api/src/libs/valkey/jobs.integration.test.ts` (also needs Valkey), `access-removal`, `card-visibility`, `chat-contact`, `health`, `plugin-permissions`, `profile-permissions`, `profile-visibility`, `security-email`, `sign-in`, `unfinished-narrowing` and `uploads.integration.test.ts` in `apps/api/src/app-tests/`, `apps/api/src/wiring/*.integration.test.ts`, `apps/chat-door/test/*.integration.test.ts`, `apps/chat/test/passkey-unlock.test.ts` (also needs Synapse), `packages/db/src/*.integration.test.ts`, `migrate.test.ts` and `roles.test.ts` in `packages/db/src/`                                                                                                                                                                                                                                                                                                                                                                         | `PGHOST` and `PGUSER` (superuser); `PGPORT`, `PGPASSWORD`, `PGDATABASE` if not default  | `docker compose up -d postgres`, then `PGHOST=127.0.0.1 PGUSER=postgres PGPASSWORD=local-only`                                                                                                                                                                                             |
| Valkey   | `apps/api/src/main.test.ts` (boot), `apps/api/src/libs/postgres/data-list.integration.test.ts`, `apps/api/src/libs/valkey/*.test.ts`, `apps/api/src/app-tests/uploads.integration.test.ts`, `apps/api/src/wiring/plugin-*.integration.test.ts`, `apps/web/src/lib/server/valkey/buckets.bun.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `VALKEY_URL` and `VALKEY_PASSWORD`                                                      | `docker compose up -d valkey`, then `VALKEY_URL=redis://127.0.0.1:6379 VALKEY_PASSWORD=local-only-valkey-password-for-tests`                                                                                                                                                               |
| Synapse  | `apps/chat-server-policy/test/*.test.ts` and `apps/chat/test/*.test.ts`, black-box tests against the `chat` profile of the root `compose.yaml`, with RustFS for attachments and a second Synapse whose sessions end after 90 seconds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `SYNAPSE_URL`, `SYNAPSE_EXPIRY_URL` and `RUSTFS_URL`; `SERVER_NAME` if not `unset.test` | `docker compose -p unset-fulltest --profile chat up -d --build --wait synapse rustfs`, then `docker compose -f apps/chat-server-policy/test/compose.yaml up -d --wait`, then `SYNAPSE_URL=http://127.0.0.1:8008 SYNAPSE_EXPIRY_URL=http://127.0.0.1:8009 RUSTFS_URL=http://127.0.0.1:9100` |
| Docker   | `deploy/test/health/health.test.ts`, black-box health checks: the indexer (from the API image) turns healthy, then unhealthy when Postgres or Tap stops answering (about 5 minutes). `deploy/test/atproto/atproto.test.ts`: staging's PDS and Tap, their passwords, networks and SQLite mode, a kill while records are written and one before Tap saved its place, and what reaches the index while Tap's proxy is away (about 8 minutes). `deploy/test/edge/edge.test.ts`: staging's Traefik in front of the PDS, its limit on password guesses and whose address counts (about 1 minute). `deploy/test/image-worker/image-worker.test.ts`: the converter built from the checkout, two of the heaviest pictures at once without swap and within its memory limit, what a job can open and what its network reaches (about a minute). `deploy/test/image-worker/converter.test.ts`: the same converter on no network: hostile pictures, metadata, a cancelled conversion, and what the container holds and can write (about half a minute). `deploy/test/image-worker/uploads.test.ts`: a member's upload through the built API and converter: no draft when any part of the screening fails, and the memory of six 30 MB pictures at once (about a minute and a half) | `HEALTH_STACK=1`                                                                        | Docker only: each test starts and removes the `compose.yaml` beside it itself, building the API image when it is missing. `HEALTH_API_IMAGE=<tag>` tests that image and builds none; CI sets it to the published one on a staging push, and elsewhere to one it builds from the checkout   |

The project name `unset-fulltest` is the one the Synapse tests expect for the database container they run commands in
(`SYNAPSE_DB_CONTAINER`). Every other test needs no service. Postgres tests make their own databases and drop them, so a
shared server is safe; do not delete a compose volume to fix a failing test.

The table follows `scripts/test-services.ts`, which `bun run test` reads. `scripts/test-services.test.ts` fails when a
test that reads one of these variables, or starts a test database, is missing from it.

## Fakes and the checks that hold them to real services

Unit tests answer for outside services with fakes. Each fake below has a check that asks the real service the same
calls, so a fake that drifts from the real answer fails somewhere. `bun run check:pds` runs the `.check.ts` files against
the chatbrowser stack (`deploy/environments/chatbrowser`), and the nightly full-stack run runs them too.
`bun run check:removals` starts two PDS of its own and shows that ended access holds while one is stopped or a process is killed
([spaces](protocol/spaces.md#running-the-check)). `bun run with:pds bun run check:relationships` does the same for friend requests, blocks
and lost notices ([friendship](protocol/friendship.md)); the PDS it is given is for `erased-notices.check.ts`.
`bun run check:audiences` starts two PDS too, and asks the profile route what each kind of reader is shown of a card at
each level on a page at each level, also while something the answer rests on cannot be read. The expected answers are in
`apps/api/src/wiring/test-audience-table.ts`, each with the document it comes from. Change one only together with that document.
A cell marked `open` is one the documents do not settle; it is not checked.
`bun run check:plugins` starts two PDS and a plugin runner of its own and takes the Hello plugin through its whole life:
approved, added, used, told of an event, switched off, exported, removed, and its values deleted. It also shows that a
job from before a change and a package with other bytes run nothing ([plugins](plugins.md)). The nightly full-stack run
runs these four.
`bun run with:pds <command>` starts a PDS for one command and removes it after, so `bun run with:pds bun run check:fence`,
`bun run with:pds bun run check:pds-away` and `bun run with:pds bun run check:relationships` need only a Postgres.
`bun run check:reports` starts an Ozone of its own and shows that what unset reports in its own name arrives, that the stand-in in
`libs/atproto/ozone.fake.ts` takes and refuses the same DID documents, and that a PDS gives nobody unset's DID or name.
`bun run check:communities` starts a group host of its own and shows where a person's rights in a community end
([communities](protocol/community.md#running-the-check)); the nightly run has a job for it.
`pds-contract.check.ts` holds each JSON answer to its output lexicon with `lexicons.assertValidXrpcOutput` from
`@atproto/api`, and reads it with the API's own adapters.
`new-card-race.check.ts` sends two creates at one record key to the PDS together, in the repo and in the personal space,
and expects one card and one save told that it did not make it. It has no community space, as the stack has no group host.
`wiring/bookmarks.check.ts` saves, repeats and removes community bookmarks in a member's personal space, and shows that they
are absent from the public repo. `space-grant.check.ts` does the same with the permissions a sign-in gives.

| Fake                                                                                                                                                                                                  | In                                                                                                                         | Checked by                                                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PDS repo and blob calls: `com.atproto.repo.*` (`uploadBlob`, `putRecord`, `getRecord`, `createRecord`, `applyWrites`, `deleteRecord`), `com.atproto.sync.getBlob`, `getLatestCommit`, `getRepoStatus` | `apps/api/src/libs/atproto/pds/*.test.ts`, `public-image.test.ts`, `libs/egress/request-caps.test.ts`                      | `apps/api/src/libs/atproto/pds-contract.check.ts`; through a real sign-in, `space-grant.check.ts` (`bun run check:fence`)                                                                                                                                                                                                 |
| PDS spaces: `com.atproto.space.*`                                                                                                                                                                     | `libs/atproto/pds/space-repo.test.ts`, `space-reader.test.ts`, `app-tests/space-sync.test.ts`, `app.test.ts`               | `apps/api/src/libs/atproto/spaces.check.ts`, `apps/api/src/wiring/bookmarks.check.ts`, `space-reader.check.ts`, `space-fence.check.ts`, `wiring/card-move.check.ts`, `space-grant.check.ts` and `apps/api/src/wiring/pds-away.check.ts` (by hand, with a Postgres), `deploy/environments/chatbrowser/space-copy.check.ts` |
| The member's PDS as OAuth server: sign-in, renewal, revocation, tokens bound to a key                                                                                                                 | `apps/api/src/libs/atproto/oauth/test-oauth-server.ts`                                                                     | `apps/api/src/wiring/second-sign-in.check.ts` (`bun run check:fence`, with a Postgres; nightly too)                                                                                                                                                                                                                       |
| PLC directory documents and `com.atproto.identity.resolveHandle`                                                                                                                                      | `libs/atproto/identity*.test.ts`, `libs/atproto/identity.fake.ts`, `libs/atproto/oauth/*.test.ts`, `libs/egress/*.test.ts` | `pds-contract.check.ts`                                                                                                                                                                                                                                                                                                   |
| Ozone: `com.atproto.moderation.createReport` through the member's PDS, `com.atproto.label.queryLabels`                                                                                                | `libs/ozone/*.test.ts`, `libs/atproto/oauth/scopes.test.ts`                                                                | `pds-contract.check.ts`                                                                                                                                                                                                                                                                                                   |
| Ozone: `com.atproto.moderation.createReport` in unset's own name                                                                                                                                      | `libs/atproto/ozone.fake.ts`                                                                                               | `apps/api/src/wiring/own-reports.check.ts` (`bun run check:reports`, with a Postgres; nightly too)                                                                                                                                                                                                                        |
| Group host: `org.atgrp.internal.*` for members, `getGroupAuth`, and `com.atproto.space.*` as the group                                                                                                | `libs/atproto/group-host/*.test.ts`, `apps/api/src/wiring/community-tab.integration.test.ts`                               | `apps/api/src/wiring/community-rights.check.ts` (`bun run check:communities`, with a Postgres; nightly too)                                                                                                                                                                                                               |
| Plugin call answers (`sh.unset.plugin.*`)                                                                                                                                                             | `modules/plugins/broker.test.ts`, `libs/plugin-sandbox/runner.integration.test.ts`                                         | `lexiconCheckedCall` in `apps/api/src/app-tests/test-deps/xrpc-output.ts`: every answer the tests see meets its output lexicon                                                                                                                                                                                            |
| `swapCommit` and the fence, and the page's lock of a sign-in from before it, against a process that slept past its page's lease                                                                       | `wiring/page-job.integration.test.ts`                                                                                      | `apps/api/src/wiring/page-turns.check.ts` (`bun run check:fence`, with a Postgres; nightly too)                                                                                                                                                                                                                           |

`bun run check:pds-away` stops and starts the PDS container that `PDS_CONTAINER` names, to check that a choice of fewer
people, or a deletion, holds while the PDS is away. Give it a container nobody else uses.

`bun run check:page-reads` counts what one visit to a member's page (and what web asks beside it), a community's page and a picture reads: the calls to
two real PDS, which it starts and removes, and to a stand-in group host, and the queries Postgres ran. It also says how many of those calls wait
for one another. It needs a Postgres started with `-c shared_preload_libraries=pg_stat_statements`, as the one in the root `compose.yaml` is, and fails when a
count changes.

No check yet: the group host's `provisionGroup` as unset's own client, whose metadata the host reads only over public
https (`check:communities` founds with an app of the host's own kind), its avatar calls (`libs/atproto/group-host/*.test.ts`), and `app.bsky.actor.getProfile` (`libs/atproto/network-history.test.ts`),
since it runs no Bluesky app view.

## In CI

`bun run check` is `bun run check:repo`, then each workspace's own `check`, then every test (`bun run test --strict`).
The `root` job runs `bun run check:repo`, the repository-wide half: format, brand drift, the root typecheck (`tsc -p
tsconfig.json` over `scripts/`, `deploy/` and the chat policy tests), lint, boundaries, unused code, advisories, release
age, lexicon compatibility, generated tables and contracts, the staging Coolify copy, the SearXNG plugin's Python tests
and the root `scripts/` tests (`bun test ./scripts`, a path; a bare `scripts` is a substring filter that also matches
`apps/*/scripts`). Among those, `compose-files.test.ts` has Docker Compose read each stack's compose file without starting
it. The other half runs per workspace:

Each workspace is one row of the `workspaces` matrix job in `ci.yml`, built from its entry in
`.github/ci-workspaces.json`: the services it starts, its command, its time
limit and its coverage floor. Services are named once there, each image pinned by digest, the same images
`compose.yaml` runs, with the variables tooling's check sets for them (Postgres: `PGHOST`, `PGPORT`, `PGUSER`,
`PGDATABASE`; Valkey: `VALKEY_URL`, `VALKEY_PASSWORD`). The `changes` job reads the
changed files and prints the affected rows (`scripts/affected-workspaces.ts`), and whether a pull
request runs the Docker tests in `deploy/test` (`stack-tests`): for a change under `deploy/`, to the API or to the image
worker. A staging push runs them in `health-stack`, which `ci` does not wait for. Both run the folders there in three jobs
side by side; a new folder with tests has to be named in both, which the root `scripts/` tests check. The `ci` gate
requires `changes`, `root`, `scan` and `traefik`, and `workspaces`, `stack-tests` and `web-and-api` where they were selected. A row first
runs `generate` in the workspace's dependencies (`bun run --if-present --filter '<package name>^...' generate`), so it lists none. To match CI locally, start the same
services and run that first:

- `api`: services `postgres`, `valkey`
- `authz`: services none
- `avatar`: services none
- `brand`: services none
- `card-grid`: services none
- `chat`: services none
- `chat-synapse` (beside `chat`): services `postgres`
- `chat-door`: services `postgres`
- `chat-envelope`: services none
- `db`: services `postgres`
- `hello`: services none
- `image-worker`: services none
- `lexicons`: services none
- `personas`: services none
- `picture-metadata`: services none
- `plugin-contract`: services none
- `plugin-runner`: services none
- `plugin-sdk`: services none
- `rendering`: services none
- `seal`: services none
- `server-kit`: services none
- `ui`: services none
- `web`: services `valkey`

An entry's `alongside` jobs are rows of their own that run whenever that workspace's row runs, in parallel with it.
`chat-synapse` runs the Synapse tests (40 minutes), so a pull request runs them only when it selects `chat`: a change in
`apps/chat`, `apps/chat-door` or a package it uses, `apps/chat-server-policy`, or a file listed for `chat` in
`PATH_READERS`. A push to `staging` runs them, and `.github/workflows/full-stack.yml` runs them again nightly. These ten files in
`apps/chat/test` need Synapse, and a bare `bun test` without it fails them by design: `attachments`,
`block-stops-chat`, `lost-everything`, `passkey-unlock`, `reactions`, `session-expiry` (also `SYNAPSE_EXPIRY_URL`),
`setup-restart`, `space-copy`, `two-members` and `verify` (each `<name>.test.ts`). Start Synapse as the table above
says, then run `bun test ./apps/chat-server-policy/test ./apps/chat/test`.

## Before and after a move

A move keeps every test. Write a JUnit report before it and another after it, for the workspaces it touches, and compare
them:

```sh
bun test --reporter=junit --reporter-outfile=/tmp/before.xml ./apps/api
bun run --cwd apps/web vitest run --reporter=junit --outputFile=/tmp/before-web.xml
bun scripts/test-ids.ts /tmp/before.xml /tmp/before-web.xml -- /tmp/after.xml /tmp/after-web.xml
```

It lists the tests that are lost, skipped now, doubled under one name, ambiguous, moved to one other file, or added, and
exits 1 for the first four. Ambiguous means more than one file could hold the test now: compare those by hand. A renamed
test shows as one lost and one added: say so in the pull request.

## IPv6 loopback

Three tests listen on or dial `::1`: `silent_address_gives_way_to_the_next` in
`apps/api/src/libs/egress/dial.test.ts`, and `default_ipv4_loopback` and `explicit_ipv6_loopback` in
`apps/web/src/listen.test.ts`. They ask `ipv6Loopback()` from `@unset-sh/server-kit/test-net` first, and are skipped,
under a name that says they need IPv6 loopback, on a machine that cannot listen on `::1` (many containers and cloud
sandboxes). With `REQUIRE_IPV6=1` a missing `::1` fails the file instead. The `api` and `web` rows set it through
`set` in `.github/ci-workspaces.json`, so CI never skips them.

## Repository scans

`sh scripts/scan/scan.sh` runs Gitleaks over the history of the checked-out commit, OSV-Scanner over every tracked lockfile, Trivy's
misconfiguration checks, and the Semgrep and ast-grep rules in `scripts/scan/`. Any finding fails it. The `scan` job in
CI runs it on every change, and the `ci` gate requires that job.

`sh scripts/scan/install.sh <dir>` installs the scanners at the pins in `scripts/scan/tools.json` (each download is
checked against its SHA-256) and in Semgrep's and ast-grep's lockfiles under `.agents/tools/`. Cloud agent sessions get
them in `.agents/tools/.runtime/scan` from `.agents/tools/setup-cloud.sh`; `scan.sh` reads that folder unless
`SCAN_TOOLS` names another. The release pins are Linux x86_64 only.

A finding that cannot be fixed at once is accepted with a dated reason that names the control limiting it and its
owner, as `.github/workflows/AGENTS.md` asks: `osv-scanner.toml` (`effectiveUntil`),
`trivyignore.yaml` (`expired_at`) or `.gitleaksignore` (one fingerprint per commit, file, rule and line). An expired
entry fails the scan again. The publishers whose images Kubernetes manifests may name are listed in
`scripts/scan/trivy-data/registries.yaml`; an image from any other fails the scan.

## Weekly

`.github/workflows/weekly.yml` runs on Mondays and on demand:

- `bun scripts/prerelease-watch.ts` lists every exact prerelease pin (the root catalog's release candidates and any
  workspace's), the OSV advisories filed against each package name, and whether npm has a newer stable release, as a
  table in the job summary. It fails on an advisory not triaged in `scripts/scan/osv-scanner.toml`, since advisory
  ranges often miss a prerelease.
- `bun scripts/repository-advisories.ts` reads the advisories that our main packages and images publish in their own
  GitHub repositories, as many of them reach neither `bun audit` nor the image scan. `scripts/repository-advisories.json`
  names each repository and what we use of it; a deployed image missing there fails its test. It fails on an advisory
  that covers our version and has no exception, on a range it cannot read for certain, and when any repository could not
  be read to the end ("not checked"). An exception in the list holds for one version and at most 60 days. `known` names
  versions that are affected whatever the advisory says, and who decides about them. It sends the job's read-only token
  to GitHub's API and nowhere else.
- `sh scripts/scan/scan.sh` on the week's code, so a new advisory against an unchanged lockfile still shows.
- `bun run mutation`: Stryker (`scripts/scan/stryker.config.json`) on `packages/authz`, the
  visibility levels. It reruns `bun test packages/authz` once per mutant in a sandbox copy, so it is slow and kept to
  one package. `scripts/mutation-score.ts` puts each mutation run's score in the job summary, below the threshold
  too, and fails when no mutant ran against the tests; the reports go to the `check-output` artifact. `thresholds.break`
  fails the job below 90%, the score of 2026-12-22 (91.84%) rounded down to 5. `low` sits at `break`, so a red score
  in the report is exactly a failing one, and `high` at 95%. Locally:
  `bun run mutation`; both mutation commands generate the lexicons first. Local runs are incremental and reuse earlier
  results from `reports/`; the weekly run passes `--force`, so every mutant runs.
- `bun run mutation:api`: the same on the API's permission code (`scripts/scan/stryker.api.config.json`): what
  decides (`libs/postgres/authorizer.ts`, `shared/authz/public-page.ts`) and route authorization
  (`shared/http/route-guards.ts`), through their own tests, which need Postgres. `thresholds.break` fails
  the job below 75%.
