# How Unset fits together

Unset combines a personal site and profile with private, encrypted direct messages. This overview helps contributors locate a change across all eight app folders, their shared packages and external services. AT Protocol holds members’ identity and records; Matrix carries conversations on a separate chat origin.

Source and deployment definitions establish what exists, not which revision a running environment currently uses. See the [deployment guide](../deploy/README.md) for environment setup and the [roadmap](roadmap.md) for planned work, including broader messaging and communities.

For a feature-by-feature view of the current implementation and its limitations, see [what exists today](current-status.md). This page describes today; the parts a refactor replaces, and when, are in [rules that are changing](current-status.md#rules-that-are-changing).

## Start with your task

- **Guides:** [running web](../apps/web/docs/site/running.md), the [deployment guide](../deploy/README.md), [adding a feature](adding-a-feature.md), [running the tests](testing.md), [writing a plugin](plugins.md) and [agents and the MCP server](agents.md).
- **Reference:** the app map below, the [stack and framework references](stack.md), [the settings each app reads](configuration.md), the [API conventions](../apps/api/docs/api-conventions.md), [trust boundaries](trust-boundaries.md), the [testing](rules/testing.md), [structure](rules/structure.md) and [config and observability](rules/config-and-observability.md) rules, the [decision records](decisions/README.md) and the [toolbox](toolbox.md) of packages already weighed.
- **Plans:** the [roadmap](roadmap.md) and [the bets we are making](bets.md).

## The apps and their boundaries

Seven of the eight app folders are Bun workspaces. `chat-server-policy`, with no `package.json`, is a Python module built into the Synapse image; `chat` builds static browser assets served by `chat-door`, rather than running its own server.

| App                                              | Responsibility and entry point                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [web](../apps/web)                               | SvelteKit pages, server rendering and the unset.sh session cookie. `server.ts` runs the built handler. Its server-only backend adapter calls the internal API through Eden Treaty.                                                                                                                                     |
| [api](../apps/api)                               | Product operations, sessions, authorization checks and AT Protocol access; `packages/db` owns the migrations. `src/main.ts` calls each area's wiring (`src/wiring/`) and mounts the internal Elysia routes.                                                                                                            |
| [chat](../apps/chat)                             | Vite and Svelte browser app for direct messages, also framed by web as its chat dock. `src/matrix/` owns Matrix SDK integration, device verification and encryption; `src/core/` defines the app’s framework-free types and rules.                                                                                     |
| [chat-door](../apps/chat-door)                   | Public chat entry point on unset.cc. `src/main.ts` serves chat assets, redeems API tickets with Synapse, and wires browser devices, passkeys and sealed storage lock keys in the `door` database schema. A separate internal listener handles counts and session-ending requests.                                      |
| [chat-server-policy](../apps/chat-server-policy) | Synapse image and `unset_chat_policy` Python module. Enforces ticket sign-in, encrypted two-person rooms, request limits and chat media policy.                                                                                                                                                                        |
| [image-worker](../apps/image-worker)             | Converts uploads, and avatars found as PNG or JPEG, into bounded, metadata-free WebP images, and hashes them. A WebP found on another server is only hashed; the API shows it stripped. `src/main.ts` accepts API requests over mutual TLS. Each decoder job runs separately from API credentials and database access. |
| [plugin-runner](../apps/plugin-runner)           | Runs each plugin backend call the API asks for in its own workerd process. See [plugins.md](plugins.md).                                                                                                                                                                                                               |
| [personas](../apps/personas)                     | Simulated members on staging only: one container per persona serves `/mcp` and `/health` for its Grok Bot and drives its own Chromium through unset's pages. Deployed as four `personas-<id>` services (`deploy/environments/staging/unset.override.yaml`).                                                            |

The following runtime view labels requests, asset delivery and event delivery. The browser contacts both web and the separate chat origin. Infrastructure services are dependencies, not additional `apps/` folders.

```mermaid
flowchart LR
  browser[Browser] -->|pages and forms| web[Web: unset.sh]
  web -->|product requests| api[Internal API]
  browser -->|chat sign-in| door[Chat door: unset.cc]
  door -->|serves assets| page[Chat assets in browser]
  page -->|Matrix requests| synapse[Synapse with chat-server-policy]
  door -->|signed requests| api
  door -->|ticket login| synapse
  door -->|browser records| pg[Postgres]
  api -->|application data| pg
  api -->|records and blobs| pds[Member PDS]
  api -->|conversion| image[Image worker]
  pds -->|public records| tap[Tap]
  tap -->|events| indexer[Indexer]
  indexer -->|projection writes| pg
  synapse -->|Matrix data| pg
  synapse -->|ciphertext| rustfs[RustFS: encrypted attachments]
```

The main app’s operations use the web-to-API boundary. Chat has its own origin, browser devices and sessions. The API signs chat tickets and coordinates account operations; the chat page runs end-to-end encryption in the browser. Its Matrix client accepts messages and shares keys only with cross-signed devices.

**API** (`apps/api`) is an Elysia server. `src/main.ts` builds each dependency once, through the area wiring in `src/wiring/`, and hands it to the routes. Sign-in is a Better Auth session plus an AT Protocol OAuth grant. Better Auth stores that session in Postgres through Drizzle on its own Bun SQL pool and Postgres role. Product queries use Drizzle on Bun's SQL client. Who may do what goes through `may()` in `apps/api/src/shared/authz`, decided from Postgres. Record shapes are the schemas in `packages/lexicons`, and `lex` generates the types.

## Where shared code belongs

The [workspace manifests](../package.json) and [stack guide](stack.md) record dependency ownership and exact versions. Shared code lives in `packages/` and consumers depend on it with `workspace:*`.

| Package path                                      | Responsibility                                                                                                                                                         |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/authz`                                  | Who sees a page or a card at each visibility level, shared by the API and web                                                                                          |
| `packages/db`                                     | Shared Drizzle schemas and database helpers, the migrations and the command that applies them                                                                          |
| `packages/lexicons`                               | `sh.unset.*` lexicons and generated validation/types, published to the workspace as `@unset-sh/lexicons`; the `com.atproto.*` calls the API makes are under `/atproto` |
| `packages/chat-envelope`, `packages/seal`         | Signed service envelopes; stored secrets bound to their row and column                                                                                                 |
| `packages/brand`, `packages/ui`                   | Visual assets and tokens; shared shadcn-svelte components                                                                                                              |
| `packages/avatar`, `packages/rendering`           | Deterministic avatars; images and embeds rendered from supplied data                                                                                                   |
| `packages/card-grid`, `packages/picture-metadata` | Card sizing and layout limits; device-side picture metadata removal                                                                                                    |
| `packages/server-kit`                             | Shared server configuration and structured logging                                                                                                                     |
| `packages/plugin-contract`, `packages/plugin-sdk` | What Core and a plugin agree on; the types and the fake Core a plugin is written and tested with                                                                       |
| `packages/plugins`                                | The approved plugins the API image carries, and their list                                                                                                             |

`deploy/services/` owns reusable service definitions, and `deploy/environments/` selects and wires them. The root `compose.yaml` supplies disposable test dependencies. Mobile apps remain planned, and background work runs in the API, except that reading Tap keeps its own process until N34; the existing image worker has the specific decoding responsibility described above.

## Follow a profile edit

Changing a display name crosses the web, API and PDS boundaries. This example describes the existing source path, not a runtime test performed for this page.

1. [`settings/profile/+page.server.ts`](../apps/web/src/routes/%28app%29/settings/profile/+page.server.ts) hands the form to [`profile-form.ts`](../apps/web/src/lib/server/profile-form.ts), which setup shares: it reads the form once and calls the backend client, whose `profile.ts` sends `PATCH /me/profile` with Eden.
2. [`modules/profile/index.ts`](../apps/api/src/modules/profile/index.ts) validates the request and requires the caller’s session and profile-update permission before calling `ProfilesPort.edit`.
3. [`modules/profile/operations.ts`](../apps/api/src/modules/profile/operations.ts) checks the edit and preserves fields it does not change.
4. [`libs/atproto/pds/profile-store.ts`](../apps/api/src/libs/atproto/pds/profile-store.ts) writes `sh.unset.actor.profile/self` with a compare-and-swap. The save names the version (`cid`) of the profile the form was opened on, so a change made since, in another tab or app, returns `conflict` rather than being overwritten, and the page shows what the profile has now; unavailable authorization or PDS access refuses the operation.

A new product operation follows those responsibilities: route and presentation in web, transport validation and product rules in the API's feature modules, and external access in `src/libs/`. `apps/api/src/wiring/` builds each area from them, and `src/main.ts` calls it. The [framework map](stack.md#framework-layout-and-project-conventions) distinguishes upstream conventions from Unset’s own boundaries.

## Add a feature

A new feature adds the same folders, named for the concept:

1. The screen in `apps/web/src/routes/<feature>/`.
2. Browser-only helpers in `apps/web/src/lib/<feature>/`, when the page must run code before it posts.
3. The call to the server in `apps/web/src/lib/server/backend/`, next to the accounts client.
4. The route in `apps/api/src/modules/<feature>/`.
5. The rule beside it, in the same folder, without I/O.
6. A new outside system only if one is needed, as `apps/api/src/libs/<system>/`.
7. A new record shape in `packages/lexicons/lexicons/sh/unset/<name>.json`, then `bun run generate` in that package.

`src/wiring/` is where the server builds what a feature needs and passes it into the module. A feature folder does not construct its own database or its own PDS client.

## Versions

[How the stack is used](stack.md) lists each pinned version, where it runs and its official documentation. The
manifests, `.bun-version` and `bun.lock` decide.

## Run the checks

From the repository root, after `bun install` and `docker compose up -d`:

```sh
bun run check
```
