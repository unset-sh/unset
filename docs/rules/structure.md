# Structure rules

These are strong defaults. Break one only when following it makes the code harder to understand, and write the reason
down where it happens (rule S10). S1, S3, S5 and S8 describe the layout of decisions
[0011](../decisions/0011-apps-and-packages-at-the-top-level.md) and
[0012](../decisions/0012-api-code-follows-elysia-feature-folders.md), both proposed; until N17 lands
([what changes, and when](../current-status.md#rules-that-are-changing)), code that still uses the old layout follows
its own folder's `AGENTS.md`.

## The rules

S1. Deployables live in `apps/`. Everything else that is code lives in `packages/`. Lexicon JSON lives in
`packages/lexicons`, plugins in `packages/plugins/<name>`, and `plugin-contract` and `plugin-sdk` sit at the top of
`packages/`. `deploy/`, `docs/` and `scripts/` hold no app code.

S2. Code starts inside the app that uses it. It moves to `packages/` only when a second real consumer imports it
today, when it is a contract between parts (lexicon code, shared schemas, the OpenFGA model until N13), or when it is shared tool
config.

S3. A feature lives in one folder. In the API that is `src/modules/<feature>/` with `index.ts` (routes and
validation), `service.ts` (rules) and `model.ts` (request and response shapes), and tests beside the file they test.
When a feature moves, the whole folder moves.

S4. Every package is named `@unset-sh/<name>` in kebab-case, its folder matches `<name>`, it lists its entry points in
`exports`, and it is imported only through them. Name packages by purpose. No `common`, `shared`, `helpers` or `misc`,
and no barrel files that re-export everything.

S5. Dependencies point one way. Inside an app: modules may use `src/libs` (clients for outside systems) and
`src/utils` (plain helpers used only in that app); in the API also `src/shared` (the few concerns several features
share, such as HTTP guards or ingestion). Apps may use `packages/` (code shared between apps). Packages never
import an app, nothing imports an app, and one feature does not import another: the shared part moves to
`src/shared`, or to a package when another app needs it.

S6. No circular dependencies, between packages or between files. Fix a cycle by moving the shared part down, or, only
if that fails, by passing a function in.

S7. Every import is declared in that package's `package.json`: workspace packages as `workspace:*`, outside libraries
as `catalog:`, so each outside library has one version in the repo.

S8. One layer between a route and an outside system: the service, which calls a client from `src/libs`. Add an
interface only at a genuine boundary: an outside system, or a second real implementation.

S9. CI runs the boundary and cycle checks (dependency-cruiser) on every pull request. A rule that is not checked will
drift.

S10. An exception is written down where it happens, with the reason and, for anything lasting, a link to an ADR. A
rule that needs a third exception gets rewritten in an ADR. A cycle is never an exception.

## Checks in CI

The `ci` workflow's root job runs `bun run check:repo`, which includes type checks and `bun run boundaries`
(dependency-cruiser over packages, scripts and deploy); its workspace jobs run each app's own check and tests. Locally,
`bun run check` runs all of it. The dependency-cruiser configs (the root one, `.dependency-cruiser.shared.cjs` and each
app's own) forbid cycles, an app importing another app, a package importing an app, and one module folder importing
another. Their paths follow the folders above.
