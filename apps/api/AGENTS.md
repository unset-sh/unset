# API instructions

Apply the root [AGENTS.md](../../AGENTS.md). This app owns product operations, domains, server libs, contracts, AT
Protocol integration and its image; [packages/db](../../packages/db/AGENTS.md) owns the schema and migrations. Web owns
screens and device integrations, `deploy/` topology and rollout. PDS image work is outside this repository.

Use `api-engineer` (including Better Auth, sessions, passkeys and OAuth); add `authorization-engineer` for permission
semantics or tuple lifecycle, `data-engineer` for persistence or migrations, `atproto-engineer` for protocol changes
([specialist guide](../../.agents/specialists/README.md)). Load the skills in [skills and tools by task](docs/skills-and-tools.md) before the work: the vendored
[Elysia v2 skill](../../.agents/skills/elysiajs/SKILL.md) for routes, and (until N13) [openfga](../../.agents/skills/openfga/SKILL.md)
with the [access instructions](../../packages/authz/AGENTS.md) for resource access.

## Contracts and layout

- Module layout and the `src/wiring/` composition root (until N17): [README](README.md#responsibility); `bun run boundaries` enforces it.
  main.ts builds the [shared clients](docs/libs.md#shared-clients-handed-to-features) and passes them; tests use `testApp()`.
- Route schemas are the contract ([API conventions](docs/api-conventions.md)). Commit no OpenAPI snapshot or generated
  `internal/app.d.ts`. Web imports only `@unset-sh/api/app`, type-only. Internal member UUIDs never become external
  identities.
- Validate inputs and responses. Keep HTTP schemas, domain ports and UI models distinct. Map provider failures to the
  approved problem contract without sensitive detail. Every route declares an authz macro (`public`, `caller`, `authz`, `worker`). Keep OpenAPI on
  the internal listener.

## Identity, authorization and integrations

- Better Auth stays in `src/libs/auth/`, with `auth.api.*` behind Unset routes. Do not mount its HTTP handler
  wholesale or leak its types or errors to domains.
- Authentication does not replace object authorization. Use `may()`; refuse deny and unavailable. Test anonymous,
  wrong-member, revoked or expired session and provider-failure paths.
- For each new or changed route, record whether it is public or which resource and permission it needs, and check the
  macro and the handler's object-level enforcement. Keep the model and SDK in `packages/authz`. Test cross-user and
  cross-organisation denial. If projected relationships change, define tuple creation, removal and recovery from stale
  or failed writes.
- Profile visibility has two levels and the stricter wins ([domains](docs/domains.md#visibility-levels)).
- Keep separate runtime, auth and migrator roles, mTLS, OAuth state and session binding, and key custody. Never weaken
  cookie, origin, CSRF, redirect or SSRF controls for local convenience.
- AT Protocol OAuth and PDS access stay in their adapter. Respect DID, URI, CID and Lexicon semantics; keep public
  records apart from private app data. Projections are not authoritative backups. Lexicons live in `packages/lexicons`.
- Chat: the API signs tickets and answers chat-door envelopes (domains/chat); keep device keys, origins, sessions apart.
- The API stores no files ([media bucket](docs/libs.md#chat-media-bucket-libsmedia-bucket)). Its
  background work is [BullMQ jobs](docs/libs.md#background-jobs-libsvalkeyjobsts) and [housekeeping](docs/libs.md#startup-and-hourly-housekeeping-serverjobscleanupts) on a timer (until N29). Graph work (until N14), plugin events (until N15) and Tap (until N34) stay in their own processes.

## PostgreSQL and Drizzle

- Product access uses Bun SQL; Better Auth its own Bun SQL pool and role. Keep ORM and Kit on the root's pinned
  release candidate. Follow [database migrations](docs/drizzle-migrations.md):
  change the owning schema, run `bun run db:generate --name <change>`, review the SQL, never use `drizzle-kit push` or
  `migrate`, and leave applied migrations and `legacy-journal.json` alone.
- Generating is not applying: verify target and authorization first. Destructive or irreversible changes need approval
  and recovery planning. Review constraints, indexes, query plans, transactions and connection limits. Do not inspect
  production rows. Regenerate `packages/db/src/auth-schema.ts` with `bun run auth:generate`.

## Verification

From `apps/api`: `bun run check` (Eden types, types, boundaries, auth and schema drift, live contract tests) and
`bun run app-types`. Use disposable Postgres and OpenFGA (until N13) from the root test Compose with synthetic fixtures;
integration tests fail rather than skip without services. Image: `docker build -f apps/api/Dockerfile .`.
A route change is complete when its access classification, object authorization, failure cases, live contract tests and
generated Eden consumer agree. A data change is complete when the reviewed migration, drift checks and disposable
integration tests agree. A green check does not mean a migration was applied.
