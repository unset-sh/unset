# Authorization package

Apply the [root instructions](../../AGENTS.md). This package owns the OpenFGA model and the `may()` capability.
Everything here about OpenFGA, its model and tuples binds until N13; `may()`, its three answers and this package's name stay
([what changes, and when](../../docs/current-status.md#rules-that-are-changing)).

Use `authorization-engineer` for delegated permission/model/tuple changes, with API callers assigned
to their owner. See the [specialist guide](../../.agents/specialists/README.md).

## Task routing

Load the matching guidance before the relevant work.

| When                                                        | Read                                                                       | Tools when needed                                                                                                                       |
| ----------------------------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Changing models, tuples, permissions or the OpenFGA adapter | [openfga](../../.agents/skills/openfga/SKILL.md)                           | Installed `fga` CLI and package OpenFGA tests on disposable data; optional `openfga` profile exposes documentation-only `openfga-docs`. |
| Reviewing authorization security or failure handling        | [code-review-security](../../.agents/skills/code-review-security/SKILL.md) | Serena research for `may()` callers; targeted Semgrep CE/ast-grep and negative authorization tests.                                     |

## Local rules

- `may()` fails closed. Unavailable or indeterminate answers never grant access; callers handle failure without a bypass.
- OpenFGA SDK types, errors and configuration stay in `src/openfga/`.
- Edit `model/*.fga` together with their `model/fga.mod` membership and `tests.fga.yaml` cases. Generated model JSON stays uncommitted.
- Profile visibility (`profile-visibility` facts, `signed_in_viewer`, `public_viewer`) mirrors the page record, which
  the member's PDS holds and decides; the tuples never grant more than it. The API holds a page to the stricter of the
  record and these tuples (apps/api `modules/profile/visible-cards.ts`) and retries a failed write. A change to fewer people that has not reached the record and
  these tuples yet is in `app.page_narrowing`, which only removes access (decision 0023). The tuples follow
  the record at each sign-in and whenever the indexer sees the page's visibility change on the network, whichever app
  changed it: the indexer queues the member in `appview.page_change` and the API's page job runs `sync`
  (`domains/profile/operations.ts`) under the page's lock, retrying with backoff until the page was read; one unread for
  a day is closed. A daily sweep queues every signed-in member again.
- Postgres decides (apps/api `libs/postgres/authorizer.ts`, `wiring/authz.ts`), from `app.profile_level` for a page. Until
  OpenFGA goes, it gets every fact as well, to go back to. Both answer the same cases; a rule changed here changes there.
  A level counts there only once it was read from the page record (`verified`), and never replaces one read later
  (`read_at`). One that is not verified goes to OpenFGA as owner-only. Ask `readingNow` before reading the page, and record under the page's lock.
- OpenFGA gets the level Postgres holds, never one straight from a caller, and Postgres is read again after each write
  ([how a level is written](../../docs/trust-boundaries.md#who-decides-who-may-read-a-page)). Queue the page before such
  a write: a check afterwards does not help when the process dies first.
- Who may read a page whose record says public or signed-in is decided in apps/api `domains/authz/public-page.ts` alone, also for
  someone with no account here and for the listings search engines get. Whatever else shows part of a page to someone
  other than its owner asks its `mayOpen` first, a page for an audience included.
- The application database remains authoritative. Relationship projections need explicit permitted writers, reconciliation and partial-failure handling; cross-system writes are not atomic.
- Model and tuple writes target an explicitly authorized environment with scoped store/model identifiers. Use disposable data for experiments.
- Production authorization changes require reviewed rollout, compatibility and recovery. Preserve the model's security boundaries when tests fail.

## Organisation-scoped grants

The model holds only what the API writes today: profiles, accounts and plugin installations (`plugins.fga`, written
by apps/api domains/plugins). Organisations, roles, communities, modules
and entitlements were drafted and removed until a feature writes them; git history has the draft. Alex's rules
for them (2026-11-30) still hold: a grant on an organisation's object counts only for that organisation's members
(no outside guests for now), an object's or role's organisation is fixed once created, and the first writer reads
both organisations from the application database and refuses a mismatch, since OpenFGA validates each tuple alone.
Open question for Alex: must community moderators be members of the community's organisation?

A model change gets a new model id. On staging, rebuild the API image first, because the model is written
from the image the API will run: `dc run --rm --no-deps openfga-model`
([staging guide](../../deploy/environments/staging/README.md)). Locally, `bun run write-model` does the same
against the selected store: it needs `FGA_URL`, `FGA_STORE_ID` and `FGA_KEY` (or `FGA_KEY_FILE`), and the store
must exist (the compose OpenFGA starts empty; create one with OpenFGA's `POST /stores`). Set the API's `OPENFGA_MODEL_ID` to the printed id, and keep the old id for rollback.

## Completion checks

Run `bun run check` here for types and `bun test packages/authz/src/openfga` from the root for adapter/model tests.
Real OpenFGA tests use `FGA_URL`/`FGA_KEY` and fail when the selected disposable service is unavailable.
Cover allowed/denied cases, unrelated users or organisations, unavailability, stale tuples and synchronization failure.

`bun run write-model` mutates the selected store; running tests does not authorize that operation.
Report the checks run and any unavailable service.
