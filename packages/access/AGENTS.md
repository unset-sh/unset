# Authorization package

Apply the [root instructions](../../AGENTS.md). This package owns the OpenFGA model and the `may()` capability.

Use `authorization-engineer` for delegated permission/model/tuple changes, with API callers assigned
to their owner. See the [specialist guide](../../.agents/specialists/README.md).

## Task routing

Load the matching guidance before the relevant work.

Tool names and profiles refer to [the installed catalog](../../.agents/tools/README.md) and [profile files](../../.agents/tools/profiles/). Use the smallest relevant tool set; optional MCP profiles require client activation and any stated authentication. Run launcher commands from the repository root.

| When                                                        | Read                                                                       | Tools when needed                                                                                                                       |
| ----------------------------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Changing models, tuples, permissions or the OpenFGA adapter | [openfga](../../.agents/skills/openfga/SKILL.md)                           | Installed `fga` CLI and package OpenFGA tests on disposable data; optional `openfga` profile exposes documentation-only `openfga-docs`. |
| Reviewing authorization security or failure handling        | [code-review-security](../../.agents/skills/code-review-security/SKILL.md) | Serena research for `may()` callers; targeted Semgrep CE/ast-grep and negative authorization tests.                                     |

## Local rules

- `may()` fails closed. Unavailable or indeterminate answers never grant access; callers handle failure without a bypass.
- OpenFGA SDK types, errors and configuration stay in `src/openfga/`.
- Edit `model/*.fga` together with their `model/fga.mod` membership and `tests.fga.yaml` cases. Generated model JSON stays uncommitted.
- Profile visibility (`profile-visibility` facts, `signed_in_viewer`, `public_viewer`) is advisory for now (Alex,
  2026-11-30). The public profile route does not enforce it, and its tuples are not reconciled with PDS records until
  AT Protocol private spaces arrive. Keep the machinery; do not rely on it for access, and do not claim enforcement.
- The application database remains authoritative. Relationship projections need explicit permitted writers, reconciliation and partial-failure handling; cross-system writes are not atomic.
- Model and tuple writes target an explicitly authorized environment with scoped store/model identifiers. Use disposable data for experiments.
- Production authorization changes require reviewed rollout, compatibility and recovery. Preserve the model's security boundaries when tests fail.

## Organisation-scoped grants

The model holds only what the API writes today: profiles and accounts. Organisations, roles, communities, modules
and entitlements were drafted and removed until a feature writes them; git history has the draft. Alex's rules
for them (2026-11-30) still hold: a grant on an organisation's object counts only for that organisation's members
(no outside guests for now), an object's or role's organisation is fixed once created, and the first writer reads
both organisations from the application database and refuses a mismatch, since OpenFGA validates each tuple alone.
Open question for Alex: must community moderators be members of the community's organisation?

A model change gets a new model id. On staging, rebuild the API image first, because the model is written
from the image the API will run: `dc run --rm --no-deps openfga-model`
([staging guide](../../deploy/environments/staging/README.md)). Locally, `bun run write-model` does the same
against the selected store. Set the API's `OPENFGA_MODEL_ID` to the printed id, and keep the old id for rollback.

## Completion checks

Run `bun run check` here for types and `bun test packages/access/src/openfga` from the root for adapter/model tests.
Real OpenFGA tests use `FGA_URL`/`FGA_KEY` and fail when the selected disposable service is unavailable.
Cover allowed/denied cases, unrelated users or organisations, unavailability, stale tuples and synchronization failure.

`bun run write-model` mutates the selected store; running tests does not authorize that operation.
Report the checks run and any unavailable service.
