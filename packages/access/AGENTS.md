# AGENTS.md: packages/access

Read the [root instructions](../../AGENTS.md). This package owns the authorization model and the `may()` capability used by callers.

## Rules

- OpenFGA is the authorization engine. Its SDK stays in `src/openfga/`; SDK types, errors and configuration do not cross that boundary.
- `may()` fails closed: an unavailable or indeterminate authorization answer never grants access. Callers must handle unavailability without bypassing checks.
- Edit the model in `model/*.fga` and its cases in `tests.fga.yaml`. Do not commit generated model JSON.
- Test allowed and denied cases, unrelated users or organisations, model changes and unavailable OpenFGA. Consider stale tuples and partial failure when changing synchronization.
- The application database remains authoritative. Define permitted writers, reconciliation and consistency explicitly for any relationship projection; do not assume writes across systems are atomic.
- Keep store/model identifiers scoped to the intended environment. Model or tuple writes are operations, not read-only analysis; use disposable development data for experiments.
- Production authorization changes need a reviewed rollout, compatibility and recovery plan. Do not weaken a model or approval gate to make a test pass.

## Verification

From this folder, `bun run check` checks types. From the repository root, `bun test packages/access/src/openfga` runs the adapter/model tests; the integration tests need the disposable OpenFGA service and its documented test configuration. `bun run write-model` writes a model and must only run against the explicitly selected, authorized environment.
