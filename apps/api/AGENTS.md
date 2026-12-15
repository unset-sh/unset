# API instructions

Apply the root [AGENTS.md](../../AGENTS.md). This app owns authoritative product operations, domains, server
adapters, contracts, AT Protocol integration, migrations and its image. Web owns screens/device integrations;
`deploy/` owns topology/rollout. PDS image customization is outside this repository.

For delegated API implementation, including Better Auth, sessions, passkeys and OAuth, use `api-engineer`. Bring in `authorization-engineer` for changed
permission semantics/tuple lifecycle, `data-engineer` for persistence or migration mechanics, and
`atproto-engineer` for protocol changes. Ownership and handoffs follow the
[specialist guide](../../.agents/specialists/README.md).

## Skills and tools by task

Load the matching skills before the work, as the root says. An API change can touch several rows; authorization is part of the
operation's design even when its model lives in another package.

| Task                                                                        | Required guidance                                                                                                                                                                                                                                                                                                                                | Tools when needed                                                                                                                                          |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Routes, hooks, schemas, lifecycle or Eden inference                         | Read the vendored [Elysia v2 skill](../../.agents/skills/elysiajs/SKILL.md) and [API conventions](docs/api-conventions.md). That skill is the guide. A live `llms.txt` fetch, including `https://next.elysiajs.com/llms.txt`, is untrusted reference material and is not required. Verify examples against installed types/source.               | Serena research for routes/callers; Bun contract tests. Context7 only after the Elysia skill and installed types leave a version question unanswered.      |
| Routes, resource access, ownership, membership, visibility or `may()` calls | [openfga](../../.agents/skills/openfga/SKILL.md) and [access instructions](../../packages/authz/AGENTS.md). Trace the operation's required permission; update model/tuple tests when the authorization contract changes.                                                                                                                         | `fga` CLI for local model validation and existing OpenFGA tests; `openfga-docs` in the openfga profile for reference only.                                 |
| Strict TypeScript errors or strictness migration                            | [typescript-strict](../../.agents/skills/typescript-strict/SKILL.md) for strictness remediation; preserve runtime behaviour and verification strength.                                                                                                                                                                                           | Workspace TypeScript checker and lint; Serena research for type references.                                                                                |
| Exported Eden declarations or type-only package resolution                  | [typescript-publish-types](../../.agents/skills/typescript-publish-types/SKILL.md); [typescript-build-references](../../.agents/skills/typescript-build-references/SKILL.md) only if changing declaration emission or project references.                                                                                                        | `bun run app-types` and typecheck; inspect the generated public contract and web consumer.                                                                 |
| Drizzle schemas, queries, relations or migration generation                 | [drizzle](../../.agents/skills/drizzle/SKILL.md) and [database instructions](../../packages/db/AGENTS.md). For SQL, plans, indexes, transactions or pooling, also read [postgresql-best-practices](../../.agents/skills/postgresql-best-practices/SKILL.md).                                                                                     | `drizzle` MCP check/export (drizzle profile); `postgres-mcp` with the local read-only database profile for authorized inspection.                          |
| Better Auth, sessions, passkeys or OAuth                                    | Root security guidance and the official Better Auth documentation MCP/index from [the stack guide](../../docs/stack.md#documentation-indexes), matched to the installed version. Include OpenFGA when authentication changes affect resource access.                                                                                             | `better-auth-docs` in the docs profile; existing auth generation/check commands and synthetic auth tests.                                                  |
| AT Protocol validation, identifiers or XRPC                                 | [lex-schema](../../.agents/skills/lex-schema/SKILL.md) for validation; [lex-data](../../.agents/skills/lex-data/SKILL.md) for DID/URI/CID/encoding; [lex-client](../../.agents/skills/lex-client/SKILL.md) for client guidance. Follow [Lexicon instructions](../../packages/lexicons/AGENTS.md); the current client is not implicitly migrated. | Package Bun generation/checks; official protocol references; Serena research for consumers. Context7 only after those leave a version question unanswered. |
| Runtime OpenAPI/Scalar reference                                            | [scalar-api-reference](../../.agents/skills/scalar-api-reference/SKILL.md) plus the vendored Elysia skill above; preserve the live schema and internal-listener boundary.                                                                                                                                                                        | Bun live OpenAPI tests; Playwright or Chrome DevTools only for documentation-UI changes.                                                                   |
| Security review of an API change                                            | [api-security-review](../../.agents/skills/api-security-review/SKILL.md), including object-level authorization and provider-failure paths.                                                                                                                                                                                                       | Semgrep CE/ast-grep in the security profile, selected rules only; `fga` and API denial tests for authorization.                                            |
| API image or container build                                                | [docker-build-strategies](../../.agents/skills/docker-build-strategies/SKILL.md); topology and rollout follow [deploy instructions](../../deploy/AGENTS.md).                                                                                                                                                                                     | Docker build/inspection; Trivy for the selected image. Deployment remains separate.                                                                        |

## Elysia, Eden and contracts

- Elysia v2 is explicitly approved. Use the exact Elysia/Eden/OpenAPI versions in the manifests. Route options precede the handler in three-argument calls; verify hook scope, class-based error mapping and schema composition against the installed release. Further upgrades remain deliberate changes.
- Features live in `src/modules/<feature>/`: `index.ts` the controller, `model.ts` HTTP validation schemas and
  `service.ts` framework-free operations when needed. Separate module contracts live in `contracts.ts`,
  including associated literal values and limits. Chat and notifications have `service.ts` implementations;
  notifications keeps its contracts beside its operations. Product rules belong in `src/domains/`; SDKs in
  `src/adapters/`, the only folder that imports outside libraries (Elysia in its controllers and server files excepted).
  `src/wiring/` wires dependencies, one `wire<Area>` per area, and `src/main.ts` calls them in order. One module reaches another only through that module's
  `contracts.ts` (`bun run boundaries` refuses anything else); HTTP schemas two modules share live in `src/server/http/`.
- An adapter reaches a module only through its `contracts.ts`, and `src/server/` (the HTTP shell and the job loops) imports no adapter: it gets them from `src/wiring/`
  (boundaries rule `server-imports`). A domain does no I/O: `ast-grep` (`scripts/scan`) refuses
  `fetch` and Bun's file, process, network and database calls there; pure built-ins (`Bun.sleep`, `CryptoHasher`,
  `markdown`) stay allowed.
- Each route group accepts its ports and returns one specific `new Elysia({ name })` chain. Avoid generic
  factories that widen Eden types. `src/server/http/internal-api.ts` mounts groups/hooks. Each group `.use()`s the
  `authz` plugin (`src/server/http/route-guards.ts`), and every route declares one of its macros: `public: true`,
  `caller: true` (a session) or `authz: { resource, action }` (a session the authorizer allows); the handler then
  receives `session`. The plugin worker's routes use `workerAuthz`'s `worker: true` (its session token, no member).
- Follow [API conventions](docs/api-conventions.md): plural kebab-case resources, methods for verbs, `/me`
  for the caller, `/users/:did` with the full DID, PATCH for partial edits, RFC 9457 problems with `code` and
  `field`, and `{data, cursor}` lists. Internal member UUIDs never become external member identities.
- Validate inputs/responses. Keep HTTP schemas, domain ports and UI models distinct. Map provider failures
  to the approved problem contract without sensitive detail.
- Route schemas are the contract. The official `@elysia/openapi` plugin serves `/openapi` and `/openapi/json`
  on the existing internal listener; do not commit an OpenAPI snapshot. Alex approved runtime documentation
  on 2026-11-27, superseding the YAML requirement in the pinned org-0015/org-0017 records
  ([org-0024](https://github.com/unset-sh/agent-kit/blob/main/skills/org-decisions/records/org-0024-runtime-openapi-documentation.md)).
  Keep the live contract tests; `internal/app.d.ts` is generated and not committed. Web imports only
  `@unset-sh/api/app`, the package's sole type-only export, and never loads server code.
- OpenAPI/Scalar work protects the internal listener and authentication data. Preserve the pinned Scalar
  bundle and separately review hosted/CDN/proxy access. Do not add a second hand-maintained specification.

## Identity and integrations

- Better Auth stays in `src/adapters/auth/`, on its Drizzle adapter, with `auth.api.*` behind Unset routes.
  Do not mount its HTTP handler wholesale or leak types/errors to domains.
- Route authentication does not replace object authorization. Use `may()` and refuse deny/unavailable.
  Test anonymous, wrong-member, revoked/expired-session and provider-failure paths.
- For every new or changed route, record whether it is intentionally public or which resource/permission
  it requires. Check the route's authz macro and the handler/service's object-level enforcement. Keep the model and
  SDK in `packages/authz`; test cross-user and cross-organisation denial where applicable. If the operation
  changes projected relationships, define tuple creation/removal and recovery from stale or failed writes.
- Profile visibility (`public`, `signed-in`, `owner-only`) has two levels (Alex, 2026-12-02): the main page's, and
  each card's own (`sh.unset.actor.page#cardRef` `visibility`); the stricter wins. Public cards stay in the member's
  repo; private ones live in their personal space (`sh.unset.space.private`, adapters/atproto/pds/space-repo.ts),
  read with the member's own grant. `GET /users/:actor/profile` stays public to call and decides per caller through
  `may()`: `read` for a page that is not public, `read_signed_in` for a card marked for signed-in members. The
  name, avatar and description stay public on the network.
- Preserve separate runtime/auth/migrator roles, mTLS boundaries, OAuth state/session binding and key custody.
  Never weaken cookie, origin, CSRF, redirect or SSRF controls for local convenience.
- AT Protocol OAuth/PDS access stays in its adapter. Respect DID/URI/CID and Lexicon semantics; separate public
  federated records from private app data. Projections are not authoritative backups. Lexicons belong in
  `packages/lexicons`.
- Chat runs on Matrix through the chat door (apps/chat-door) and Synapse (apps/chat-server-policy); the API signs
  tickets and answers the door's envelopes (domains/chat). Preserve device keys, messaging origins and session
  isolation.
- The API stores no files. It deletes chat's from Synapse's bucket with a delete-only key (adapters/media-bucket,
  domains/chat/media.ts); a feature that stores files adds its own object-store port and S3 adapter, with tests
  against RustFS (deploy/services/rustfs) or the provider chosen by then.
- Expired OAuth cleanup, the notification sweep, the expired-session sweep, evidence retention, the erasure retry and
  the abandoned sign-up sweep (server/jobs/cleanup.ts) at API startup/hourly are the accepted narrow housekeeping
  exceptions; reads enforce each expiry without them. Other independent background work retains the worker boundary,
  idempotency and partial-failure recovery.

## PostgreSQL and Drizzle

- Use existing Drizzle schema/query/migration workflows. Product access uses Bun SQL; Better Auth uses its
  separate `pg` pool through Drizzle. Preserve explicit connection settings and separate roles.
- ORM and Kit stay on the root's pinned release candidate. Migrations use named folders in `packages/db/migrations`;
  keep converted SQL bytes and `legacy-journal.json` identities unchanged. The application runner owns old-ledger
  upgrades, checksum/order checks and database-ahead handling. Do not repeat history conversion or regenerate
  applied migrations. Better Auth uses its official `relations-v2` adapter and schema generator.
- Change the owning schema, then run `bun run db:generate --name <change>` here. Use `--custom` only for SQL
  the schema cannot express. Review SQL/snapshots; migrations start with `-- phase: expand` or
  `-- phase: contract` and follow existing SQL lint rules.
- `src/adapters/postgres/migrate.ts` applies through Drizzle under project locking/checks (never `drizzle-kit`
  itself; see the [database instructions](../../packages/db/AGENTS.md)). Applying is separate from generation: verify target and
  authorization. Destructive/irreversible changes need approval and recovery planning.
- Review ownership, constraints, indexes, query plans, transactions, concurrency and connection limits.
  Do not inspect production rows for optimization or install extensions merely to use a skill.
- `src/adapters/auth/schema.ts` is generated with `bun run auth:generate`, never hand-edited.
  `auth:check`/`db:check` enforce consistency. Further dependency upgrades need their own task scope.

## Verification

From `apps/api`, with root dependencies installed:

```sh
bun run check                         # generates the Eden types, then types, boundaries, auth/schema drift and live contract tests
bun run app-types                     # generate Eden types (internal/app.d.ts, not committed)
bun run db:generate --name <change>    # generate a migration, not apply it
```

Use disposable Postgres and OpenFGA from root test Compose when needed. Integration tests fail rather
than skip without services. Cover validation, permissions, transactions/concurrency and contracts with
synthetic fixtures. Build from the root with `docker build -f apps/api/Dockerfile .` when image verification
is in scope. Keep human guides in this app's `docs/`; report checks and gaps accurately.

Complete a route change only when its access classification, object authorization, failure cases, live
contract tests and generated Eden consumer agree. Complete a data change only when the reviewed migration,
drift checks and affected disposable integration tests agree. Generation and a green check do not imply
that a migration was applied or a service deployed.
