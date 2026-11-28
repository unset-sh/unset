# API instructions

Apply the root [AGENTS.md](../../AGENTS.md). This app owns authoritative product operations, domains, server
adapters, contracts, AT Protocol integration, migrations and its image. Web owns screens/device integrations;
`deploy/` owns topology/rollout. PDS image customization is outside this repository.

## Elysia, Eden and contracts

- Follow installed Elysia 1.x/Eden versions. Do not apply Elysia 2 release-candidate guidance or upgrade to match it.
- Features live in `src/modules/<feature>/`: `index.ts` the controller, `model.ts` validation schemas and
  `service.ts` the framework-free port. Product rules belong in `src/domains/`; SDKs in `src/adapters/`.
  `src/main.ts` wires dependencies.
- Each route group accepts its ports and returns one specific `new Elysia({ name })` chain. Avoid generic
  factories that widen Eden types. `src/server/internal-api.ts` mounts groups/hooks; register new groups in
  `ROUTE_ACCESS` with their access policy.
- Follow [API conventions](docs/api-conventions.md): plural kebab-case resources, methods for verbs, `/me`
  for the caller, `/users/:did` with the full DID, PATCH for partial edits, RFC 9457 problems with `code` and
  `field`, and `{data, cursor}` lists. Internal member UUIDs never become external member identities.
- Validate inputs/responses. Keep HTTP schemas, domain ports and UI models distinct. Map provider failures
  to the approved problem contract without sensitive detail.
- Route schemas are the contract. The official `@elysia/openapi` plugin serves `/openapi` and `/openapi/json`
  on the existing internal listener; do not commit an OpenAPI snapshot. Alex approved runtime documentation
  on 2026-11-27, superseding the YAML requirement in the pinned org-0015/org-0017 records
  ([org-0024](https://github.com/unset-sh/agent-kit/blob/main/skills/org-decisions/records/org-0024-runtime-openapi-documentation.md)).
  Keep the live contract tests and regenerate/commit `internal/app.d.ts` with route changes. Web imports only
  `@unset-sh/api/app`, the package's sole type-only export, and never loads server code.
- OpenAPI/Scalar work protects the internal listener and authentication data. Preserve the pinned Scalar
  bundle and separately review hosted/CDN/proxy access. Do not add a second hand-maintained specification.

## Identity and integrations

- Better Auth stays in `src/adapters/auth/`, on its Drizzle adapter, with `auth.api.*` behind Unset routes.
  Do not mount its HTTP handler wholesale or leak types/errors to domains.
- Route authentication does not replace object authorization. Use `may()` and refuse deny/unavailable.
  Test anonymous, wrong-member, revoked/expired-session and provider-failure paths.
- Preserve separate runtime/auth/migrator roles, mTLS boundaries, OAuth state/session binding and key custody.
  Never weaken cookie, origin, CSRF, redirect or SSRF controls for local convenience.
- AT Protocol OAuth/PDS access stays in its adapter. Respect DID/URI/CID and Lexicon semantics; separate public
  federated records from private app data. Projections are not authoritative backups. Lexicons belong in
  `packages/lexicons`.
- Matrix is a capability integration to design, not an assumed installed service. Preserve device keys,
  messaging origins and session isolation.
- Product storage uses its object-store port; the S3 adapter owns compatibility. RustFS settings belong in
  tests/deployment. Test actual S3 behaviour and PDS needs before changing provider.
- Expired OAuth cleanup at API startup/hourly is the accepted narrow housekeeping exception. Other independent
  background work retains the worker boundary, idempotency and partial-failure recovery.

## PostgreSQL and Drizzle

- Use existing Drizzle schema/query/migration workflows. Product access uses Bun SQL; Better Auth uses its
  separate `pg` pool through Drizzle. Preserve explicit connection settings and separate roles.
- ORM and Kit are explicitly pinned to `1.0.0-rc.6` for the approved v1 upgrade. Migrations use named folders;
  keep converted SQL bytes and `legacy-journal.json` identities unchanged. The application runner owns old-ledger
  upgrades, checksum/order checks and database-ahead handling. Do not repeat history conversion or regenerate
  applied migrations. Better Auth uses its official `relations-v2` adapter and schema generator.
- Change the owning schema, then run `bun run db:generate --name <change>` here. Use `--custom` only for SQL
  the schema cannot express. Review SQL/snapshots; migrations start with `-- phase: expand` or
  `-- phase: contract` and follow existing SQL lint rules.
- `src/adapters/postgres/migrate.ts` applies through Drizzle under project locking/checks. Never run
  `drizzle-kit migrate` or `drizzle-kit push`. Applying is separate from generation: verify target and
  authorization. Destructive/irreversible changes need approval and recovery planning.
- Review ownership, constraints, indexes, query plans, transactions, concurrency and connection limits.
  Do not inspect production rows for optimization or install extensions merely to use a skill.
- `src/adapters/auth/schema.ts` is generated with `bun run auth:generate`, never hand-edited.
  `auth:check`/`db:check` enforce consistency. Further dependency upgrades need their own task scope.

## Verification

From `apps/api`, with root dependencies installed:

```sh
bun run check                         # types, boundaries, auth/schema drift, live contract tests and Eden drift
bun run app-types                     # regenerate Eden types
bun run db:generate --name <change>    # generate a migration, not apply it
```

Use disposable Postgres, OpenFGA and RustFS from root test Compose when needed. Integration tests fail rather
than skip without services. Cover validation, permissions, transactions/concurrency and contracts with
synthetic fixtures. Build from the root with `docker build -f apps/api/Dockerfile .` when image verification
is in scope. Keep human guides in this app's `docs/`; report checks and gaps accurately.
