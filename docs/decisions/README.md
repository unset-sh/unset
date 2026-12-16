# Decision records

This repository's own decisions. Each record is `NNNN-title-with-dashes.md`, written from [the template](template.md).
Numbers are never reused, and an accepted record is not edited: a later one supersedes it, and the old one's status
line names it. New records for this repository go only in this folder.

| Record                                                          | Decision                                                          |
| --------------------------------------------------------------- | ----------------------------------------------------------------- |
| [0001](0001-card-grid-format.md)                                | How the profile page's card grid is stored (lexicon)              |
| [0002](0002-type-only-edges.md)                                 | Type-only imports may form cycles and reach the API app           |
| [0003](0003-agent-sessions-are-their-own-kind.md)               | Agent sessions are their own kind                                 |
| [0004](0004-recovery-proves-identity-inside-unset.md)           | Recovery proves identity inside unset first                       |
| [0005](0005-brand-contract-and-guide.md)                        | Brand: own the brand contract and its guide                       |
| [0006](0006-brand-initial-contract-version.md)                  | Brand: start the contract and guide at 0.1.1                      |
| [0007](0007-brand-design-system-carry-back.md)                  | Brand: carry back the unset.sh design system                      |
| [0008](0008-brand-monorepo-only.md)                             | Brand lives only in the monorepo                                  |
| [0009](0009-brand-transparent-assets.md)                        | Brand: transparent marks and icons                                |
| [0010](0010-follow-each-tools-documented-way.md)                | Follow each tool's documented way                                 |
| [0011](0011-apps-and-packages-at-the-top-level.md)              | Apps for what we deploy, packages for the rest                    |
| [0012](0012-api-code-follows-elysia-feature-folders.md)         | API code follows Elysia's feature folders                         |
| [0013](0013-background-work-runs-from-the-api-image.md)         | Background work runs as processes of the API image                |
| [0014](0014-plugins-are-trusted-packages-with-a-manifest.md)    | Plugins are trusted packages with a manifest                      |
| [0015](0015-extensions-live-with-the-software-they-extend.md)   | Extensions live with the software they extend                     |
| [0016](0016-outside-services-one-folder-each.md)                | Outside services: one folder each, named after the software       |
| [0017](0017-packages-db-is-the-database-home.md)                | packages/db is the one home for unset's database                  |
| [0018](0018-every-pds-is-treated-the-same.md)                   | Every PDS is treated the same, ours included                      |
| [0019](0019-tracing-comes-from-traefik-and-opentelemetry.md)    | Tracing comes from Traefik and OpenTelemetry                      |
| [0020](0020-core-uses-community-lexicons.md)                    | Core uses community lexicons; app ones only through add-ons       |
| [0021](0021-bun-runs-and-each-app-tests-with-its-own-runner.md) | Bun runs and installs; each app tests with its framework's runner |
| [0022](0022-built-ins-and-proven-packages-first.md)             | Built-ins and proven packages come before our own code            |

## Rules at a glance

Each line is the rule; the record holds the reason and when an exception is fine. Behind all of them: members own
their data, so it lives on their PDS first and anything unset stores stays portable.

Accepted:

- 0003: agent sessions are their own kind, apart from member sign-in sessions, and survive sign-out.
- 0004: recovery proves identity inside unset first (another passkey, an authenticator code or a recovery key); the
  email code is the weakest option.
- 0005 to 0009: `packages/brand` is the only source of the brand, private to this repo; marks and icons are
  transparent.

Proposed (direction decided 2026-12-15, records waiting for approval; the folder move brings the code in line):

- 0001: the card grid is stored on the page as x, y, w, h on 5 columns; readers clamp; tablet and phone layouts are
  worked out, never stored.
- 0002: an import cycle is refused only when every step is a run-time import; web imports the API's type only from
  `src/lib/server/backend/`.
- 0010: follow each tool's documented way, with standard names.
- 0011: code lives in `apps/` (what we deploy) and `packages/` (the rest); Bun workspaces with catalog versions;
  Turborepo runs tasks; each package extends a shared base tsconfig.
- 0012: API features live in `src/modules/<feature>/` (`index.ts` routes and checks, `service.ts` rules, `model.ts`
  shapes); clients for outside systems in `src/libs/`; API-only helpers in `src/utils/`; `main.ts` builds each client
  once and passes it in; features don't import each other.
- 0013: one API image; the indexer, workers and jobs run as their own processes from it; the image worker runs in its
  own container with no secrets and no network.
- 0014: plugins are trusted packages in `packages/plugins/` with a schema-checked manifest; members approve operations
  and outside sites; outside calls go through Core's fetch gate; plugins never ship extensions.
- 0015: our code inside outside software lives in `deploy/services/<software>/extension/`.
- 0016: each outside service has its own folder in `deploy/services/`, named after the software, with its own compose
  file and a pinned version; its code is never copied here.
- 0017: `packages/db` is the one home for the database: Drizzle in one style on Bun's SQL driver, one driver with two
  logins (unset's, and Better Auth's in schema `auth`).
- 0018: every PDS is treated the same, ours included: write through the member's OAuth grant, read through the
  indexer; the PDS admin secret never appears in product code.
- 0019: traces start at Traefik's OpenTelemetry tracing; outside trace headers are dropped at the gate; the API returns
  the trace ID in a response header.
- 0020: core uses `com.atproto.*` and community lexicons; one app's lexicons (such as `app.bsky.*`) only through
  add-ons; `sh.unset.*` only when nothing fits.
- 0021: Bun installs packages and runs server code; Vite builds the SvelteKit apps; `bun test` for server code, Vitest
  under Node for SvelteKit apps, Playwright inside each app.
- 0022: built-ins, then proven packages ([toolbox](../toolbox.md)), then our own code; never our own cryptography (Web
  Crypto, then jose, @atproto/crypto or Noble; chat encryption stays inside matrix-js-sdk).

## Organisation records

Records for every unset-sh repository live in
[`.claude/skills/org-decisions/records/`](../../.claude/skills/org-decisions/records/). They are copies synced from
`unset-sh/agent-kit` and checked by `sync.mjs --check`, so they stay there; change them in agent-kit. org-0021 is
missing upstream.

## Moved records

Brand's records 0001 to 0005 lived in `packages/brand/docs/decisions/` and are now 0005 to 0009 here, in the same
order. Each one's status line names its old number. Brand's build reads 0005 and 0007 as repository records
(`packages/brand/src/contract.json`), resolved from the repository root.
