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
- The page record on the member's PDS decides who sees a page; the tuples (`signed_in_viewer`, `public_viewer`) never
  grant more. The API holds a page to the stricter of the two, and to `app.page_narrowing`, which only removes access
  (decision 0023). [How a level is written, repaired and closed](../../docs/trust-boundaries.md#who-decides-who-may-read-a-page).
- Postgres decides (`app.profile_level`, apps/api `libs/postgres/authorizer.ts`). Until OpenFGA goes, it answers the same
  cases, to go back to; a rule changed here changes there. It gets the level Postgres holds, never one from a caller.
- Writing a level: take the page's lock, ask `readingNow` before reading the page, and queue the page before the first
  write. A check afterwards does not help when the process dies first.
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

A model change gets a new model id. On staging, follow the
[staging guide](../../deploy/environments/staging/README.md): rebuild the API image first, and keep the old id for
rollback. Locally, `bun run write-model` writes to the selected store, which must exist: it needs `FGA_URL`,
`FGA_STORE_ID` and `FGA_KEY` (or `FGA_KEY_FILE`). Set the API's `OPENFGA_MODEL_ID` to the printed id.

## Completion checks

Run `bun run check` here for types and `bun test packages/authz/src/openfga` from the root for adapter/model tests.
Real OpenFGA tests use `FGA_URL`/`FGA_KEY` and fail when the selected disposable service is unavailable.
Cover allowed/denied cases, unrelated users or organisations, unavailability, stale tuples and synchronization failure.

`bun run write-model` mutates the selected store; running tests does not authorize that operation.
Report the checks run and any unavailable service.
