# Decision records

This repository's own decisions. Each record is `NNNN-title-with-dashes.md`, written from [the template](template.md).
Numbers are never reused, and an accepted record is not edited: a later one supersedes it, and the old one's status
line names it. New records for this repository go only in this folder.

| Record                                                                   | Decision                                                          |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| [0001](0001-card-grid-format.md)                                         | How the profile page's card grid is stored (lexicon)              |
| [0002](0002-type-only-edges.md)                                          | Type-only imports may form cycles and reach the API app           |
| [0003](0003-agent-sessions-are-their-own-kind.md)                        | Agent sessions are their own kind                                 |
| [0004](0004-recovery-proves-identity-inside-unset.md)                    | Recovery proves identity inside unset first                       |
| [0005](0005-brand-contract-and-guide.md)                                 | Brand: own the brand contract and its guide                       |
| [0006](0006-brand-initial-contract-version.md)                           | Brand: start the contract and guide at 0.1.1                      |
| [0007](0007-brand-design-system-carry-back.md)                           | Brand: carry back the unset.sh design system                      |
| [0008](0008-brand-monorepo-only.md)                                      | Brand lives only in the monorepo                                  |
| [0009](0009-brand-transparent-assets.md)                                 | Brand: transparent marks and icons                                |
| [0010](0010-follow-each-tools-documented-way.md)                         | Follow each tool's documented way                                 |
| [0011](0011-apps-and-packages-at-the-top-level.md)                       | Apps for what we deploy, packages for the rest                    |
| [0012](0012-api-code-follows-elysia-feature-folders.md)                  | API code follows Elysia's feature folders                         |
| [0013](0013-background-work-runs-inside-the-api.md)                      | Background work runs inside the API; untrusted work apart         |
| [0014](0014-plugins-are-approved-packages-run-in-isolation.md)           | Plugins are approved packages, bundled and run in isolation       |
| [0015](0015-extensions-live-with-the-software-they-extend.md)            | Extensions live with the software they extend                     |
| [0016](0016-outside-services-one-folder-each.md)                         | Outside services: one folder each, named after the software       |
| [0017](0017-packages-db-is-the-database-home.md)                         | packages/db is the one home for unset's database                  |
| [0018](0018-every-pds-is-treated-the-same.md)                            | Every PDS is treated the same, ours included                      |
| [0019](0019-sveltekit-starts-trusted-traces.md)                          | SvelteKit starts trusted traces                                   |
| [0020](0020-core-uses-community-lexicons.md)                             | Core uses community lexicons; app ones only through add-ons       |
| [0021](0021-bun-runs-and-each-app-tests-with-its-own-runner.md)          | Bun runs and installs; each app tests with its framework's runner |
| [0022](0022-built-ins-and-proven-packages-first.md)                      | Built-ins and proven packages come before our own code            |
| [0023](0023-a-pending-change-only-removes-access.md)                     | A pending change may remove access, never grant it                |
| [0024](0024-a-fence-orders-writes-to-a-members-spaces.md)                | A fence orders the writes to a member's spaces                    |
| [0025](0025-ended-access-holds-before-the-records-say-so.md)             | Access a member ended is gone before the records say so           |
| [0026](0026-long-work-holds-a-lease.md)                                  | A lease where late writes are refused, a held lock elsewhere      |
| [0027](0027-the-chat-door-gets-its-own-api-listener.md)                  | The chat door gets its own API listener                           |
| [0029](0029-the-index-remembers-up-to-where-it-knows-what-is-deleted.md) | The index remembers up to where it knows what is deleted          |
| [0030](0030-a-card-keeps-the-store-it-came-from.md)                      | A card keeps the store it came from                               |
| [0031](0031-the-inbox-reads-what-a-member-hides-from-postgres.md)        | The inbox reads what a member hides from Postgres                 |
| [0032](0032-a-look-is-part-of-its-page.md)                               | A look is part of its page                                        |
| [0034](0034-friendships-other-apps-can-read.md)                          | A friendship is a request and a response any app can read         |
| [0035](0035-one-record-holds-a-members-choices.md)                       | One record holds a member's choices                               |

## Rules at a glance

Each line is the rule; the record holds the reason and when an exception is fine. Behind all of them: members own
their data, so it lives on their PDS first and anything unset stores stays portable.

Accepted:

- 0003: agent sessions are their own kind, apart from member sign-in sessions, and survive sign-out.
- 0004: recovery proves identity inside unset first (another passkey, an authenticator code or a recovery key); the
  email code is the weakest option.
- 0005 to 0009: `packages/brand` is the only source of the brand, private to this repo; marks and icons are
  transparent.

Proposed (direction decided 2026-12-15, records waiting for approval). 0012, 0013, 0014, 0016, 0017, 0019 and 0022 were
corrected on 2026-12-22 and describe where the refactor goes. What binds until each step lands is in
[rules that are changing](../current-status.md#rules-that-are-changing):

- 0001: the card grid is stored on the page as x, y, w, h on 5 columns; readers clamp; tablet and phone layouts are
  worked out, never stored.
- 0002: an import cycle is refused only when every step is a run-time import; web imports the API's type only from
  `src/lib/server/backend/`.
- 0010: follow each tool's documented way, with standard names.
- 0011: code lives in `apps/` (what we deploy) and `packages/` (the rest); Bun workspaces with catalog versions;
  Bun runs their tasks (Turborepo was never brought in); each package extends a shared base tsconfig.
- 0012: the API is 16 Elysia plugins in `src/modules/<feature>/` (`index.ts` routes and checks, `service.ts` rules,
  `model.ts` shapes) composed in `app.ts`; clients for outside systems in `src/libs/`; `main.ts` starts shared
  infrastructure once; contracts only at a genuine boundary; features don't import each other.
- 0013: plain BullMQ workers run inside the API on a Valkey of their own; jobs carry identifiers, facts stay in
  Postgres; one Tap consumer in the API; the image worker and plugin runs stay isolated processes.
- 0014: approved plugins are bundled by hash; each run is its own process with no network; consent is in Postgres,
  values in the member's Space; one switch disables a plugin everywhere; plugins never ship extensions.
- 0015: our code inside outside software lives in `deploy/services/<software>/extension/`.
- 0016: each outside service has its own folder in `deploy/services/`, named after the software, with its own compose
  file and a pinned version; its code is never copied here. Compose now, production on K3s later.
- 0017: `packages/db` is the one home for the database: Drizzle on Bun's SQL driver, native SQL only where Drizzle
  can't; two application logins (unset's, and Better Auth's in schema `auth`), a migration role. Four pools were
  planned; 0026 says why there are more.
- 0018: every PDS is treated the same, ours included: write through the member's OAuth grant; read public
  records through the indexer's projection, and protected ones straight from the member's PDS; the PDS admin secret never appears in product code.
- 0019: SvelteKit starts each trace; Traefik removes outside trace headers, and they are never trusted.
- 0020: core uses `com.atproto.*` and community lexicons; one app's lexicons (such as `app.bsky.*`) only through
  add-ons; `sh.unset.*` only when nothing fits.
- 0021: Bun installs packages and runs server code; Vite builds the SvelteKit apps; `bun test` for server code, Vitest
  under Node for SvelteKit apps, Playwright inside each app.
- 0022: built-ins, then proven packages ([toolbox](../toolbox.md)), then our own code; never our own cryptography (Web
  Crypto, then jose, @atproto/crypto or Noble; chat encryption stays inside matrix-js-sdk). Outside calls use our
  guarded fetch; Ky and Hatchet are options only.
- 0023: a change to fewer people is recorded in Postgres before any other write and holds every other reader to the
  stricter level until it is done; a failure or a retry never opens anything.
- 0024: every batch that changes a page in a member's spaces ends the newest fence record there and creates the next, so of
  two batches built on the same read only one lands.
- 0025: what a member ends is recorded in Postgres before any other write and takes the access away until the records say
  the same; it never gives any.
- 0026: work takes a lease only where whatever it writes to refuses a late write; all other work keeps a held lock.
- 0027: the chat door calls the API on a listener of its own with its own CA, so the TLS handshake proves which caller
  it is.
- 0029: the index keeps the revision of each account's last delete; an older write that would add a record is shown to
  nobody until the member's PDS was asked.
- 0030: a picture is given only through a card its asker is shown, and a member's is read from that card's store alone, so
  no protected card's picture is looked for in public.
- 0031: the inbox lists and counts by the member's notification choices as last read, kept in Postgres; hiding a sender
  holds there first, and choices never read hold notices back.
- 0032: a member's look is part of their page's record; the earlier record of its own is read only while the page has none.
- 0034: a friendship is a request and a response that names it, each in its writer's repo in the other's inbox; a refusal
  wins and a missing record ends nothing. Off until accepted.
- 0035: a member's private choices are one record with optional sections, `sh.unset.preferences`; every save takes the
  record's one lock and says only what it changes.
- 0036: the health answers stay on loopback unless a setting opens them; on K3s one pod may ask, by a network rule.

## Organisation records

Records for every unset-sh repository live in
[`.claude/skills/org-decisions/records/`](../../.claude/skills/org-decisions/records/). They are copies synced from
`unset-sh/agent-kit` and checked by `sync.mjs --check`, so they stay there; change them in agent-kit. org-0021 is
missing upstream.

## Moved records

Brand's records 0001 to 0005 lived in `packages/brand/docs/decisions/` and are now 0005 to 0009 here, in the same
order. Each one's status line names its old number. Brand's build reads 0005 and 0007 as repository records
(`packages/brand/src/contract.json`), resolved from the repository root.
