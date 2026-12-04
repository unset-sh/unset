# How Unset fits together

Unset combines a personal site and profile with private, encrypted direct messages. This overview helps contributors locate a change across all seven app folders, their shared packages and external services. AT Protocol holds members’ identity and records; Matrix carries conversations on a separate chat origin.

This describes the implementation at [ee241561](https://github.com/unset-sh/unset/tree/ee241561287d51af5bc68b94f2848eb3de849909), checked on 2026-12-04. Source and deployment definitions establish what exists, not which revision a running environment currently uses. See the [deployment guide](https://github.com/unset-sh/unset/blob/ee241561287d51af5bc68b94f2848eb3de849909/deploy/README.md) for environment setup and the [roadmap](roadmap.md) for planned work, including broader messaging and communities.

## Start with your task

To run or use the app locally, start with [running web](https://github.com/unset-sh/unset/blob/ee241561287d51af5bc68b94f2848eb3de849909/apps/web/docs/site/running.md) and the [deployment guide](https://github.com/unset-sh/unset/blob/ee241561287d51af5bc68b94f2848eb3de849909/deploy/README.md). To change the product, use the app map below, the [stack and framework references](stack.md), and the [API conventions](https://github.com/unset-sh/unset/blob/ee241561287d51af5bc68b94f2848eb3de849909/apps/api/docs/api-conventions.md).

## The apps and their boundaries

Six app folders are Bun workspace members. `chat-server-policy` is a Python module built into the Synapse image; `chat` builds static browser assets served by `chat-door`, rather than running its own server.

| App                                                                                                                           | Responsibility and entry point                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [web](https://github.com/unset-sh/unset/tree/ee241561287d51af5bc68b94f2848eb3de849909/apps/web)                               | SvelteKit pages, server rendering and the unset.sh session cookie. `server.ts` runs the built handler. Its server-only backend adapter calls the internal API through Eden Treaty.                                                                                                |
| [api](https://github.com/unset-sh/unset/tree/ee241561287d51af5bc68b94f2848eb3de849909/apps/api)                               | Product operations, sessions, authorization checks, AT Protocol access and database migrations. `src/main.ts` constructs dependencies and mounts the internal Elysia routes.                                                                                                      |
| [chat](https://github.com/unset-sh/unset/tree/ee241561287d51af5bc68b94f2848eb3de849909/apps/chat)                             | Vite and Svelte browser app for direct messages, also framed by web as its chat dock. `src/matrix/` owns Matrix SDK integration, device verification and encryption; `src/core/` defines the app’s framework-free types and rules.                                                |
| [chat-door](https://github.com/unset-sh/unset/tree/ee241561287d51af5bc68b94f2848eb3de849909/apps/chat-door)                   | Public chat entry point on unset.cc. `src/main.ts` serves chat assets, redeems API tickets with Synapse, and wires browser devices, passkeys and sealed storage lock keys in the `door` database schema. A separate internal listener handles counts and session-ending requests. |
| [chat-server-policy](https://github.com/unset-sh/unset/tree/ee241561287d51af5bc68b94f2848eb3de849909/apps/chat-server-policy) | Synapse image and `unset_chat_policy` Python module. Enforces ticket sign-in, encrypted two-person rooms, request limits and chat media policy.                                                                                                                                   |
| [image-worker](https://github.com/unset-sh/unset/tree/ee241561287d51af5bc68b94f2848eb3de849909/apps/image-worker)             | Converts profile-library uploads into bounded, metadata-free WebP images. `src/main.ts` accepts API requests over mutual TLS. Each decoder job runs separately from API credentials and database access.                                                                          |
| [indexer](https://github.com/unset-sh/unset/tree/ee241561287d51af5bc68b94f2848eb3de849909/apps/indexer)                       | `src/main.ts` consumes Tap events and writes the public-record AppView projection in Postgres. The API reads that projection; the indexer serves no requests. The member’s Personal Data Server (PDS) remains authoritative.                                                      |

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
  api -->|permissions| fga[OpenFGA]
  api -->|records and blobs| pds[Member PDS]
  api -->|conversion| image[Image worker]
  pds -->|public records| tap[Tap]
  tap -->|events| indexer[Indexer]
  indexer -->|projection writes| pg
  synapse -->|Matrix data| pg
  synapse -->|ciphertext| rustfs[RustFS: encrypted attachments]
```

The main app’s operations use the web-to-API boundary. Chat has its own origin, browser devices and sessions. The API signs chat tickets and coordinates account operations; the chat page runs end-to-end encryption in the browser. Its Matrix client accepts messages and shares keys only with cross-signed devices.

Chat attachments are encrypted in the browser before upload to Synapse, which stores ciphertext through its S3 provider in RustFS. They do not use the profile image worker. Profile-library pictures instead pass through the API and image worker before storage on the member’s PDS. See the [Synapse and attachment guide](https://github.com/unset-sh/unset/blob/ee241561287d51af5bc68b94f2848eb3de849909/deploy/services/synapse/README.md) and [browser attachment implementation](https://github.com/unset-sh/unset/blob/ee241561287d51af5bc68b94f2848eb3de849909/apps/chat/src/matrix/attachments.ts).

## Where shared code belongs

The [workspace manifests](https://github.com/unset-sh/unset/blob/ee241561287d51af5bc68b94f2848eb3de849909/package.json) and [stack guide](stack.md) record dependency ownership and exact versions. Shared code lives in `packages/` and consumers depend on it with `workspace:*`.

| Package path                                      | Responsibility                                                                                           |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `packages/authz`                                  | OpenFGA model and the `may()` authorization boundary                                                     |
| `packages/db`                                     | Shared Drizzle schemas and database helpers; API owns migrations                                         |
| `packages/lex`                                    | `sh.unset.*` lexicons and generated validation/types, published to the workspace as `@unset-sh/lexicons` |
| `packages/chat-envelope`, `packages/seal`         | Signed service envelopes; stored secrets bound to their row and column                                   |
| `packages/brand`, `packages/ui`                   | Visual assets and tokens; shared shadcn-svelte components                                                |
| `packages/avatar`, `packages/rendering`           | Deterministic avatars; images and embeds rendered from supplied data                                     |
| `packages/card-grid`, `packages/picture-metadata` | Card sizing and layout limits; device-side picture metadata removal                                      |
| `packages/server-kit`                             | Shared server configuration and structured logging                                                       |

`deploy/services/` owns reusable service definitions, and `deploy/environments/` selects and wires them. The root `compose.yaml` supplies disposable test dependencies. A general background worker and mobile apps remain planned; the existing image worker has the specific decoding responsibility described above.

## Follow a profile edit

Changing a display name crosses the web, API and PDS boundaries. This example describes the existing source path, not a runtime test performed for this page.

1. [`settings/profile/+page.server.ts`](https://github.com/unset-sh/unset/blob/ee241561287d51af5bc68b94f2848eb3de849909/apps/web/src/routes/%28app%29/settings/profile/+page.server.ts) decodes the form and calls the accounts port. The backend’s `profile.ts` sends `PATCH /me/profile` with Eden.
2. [`modules/profile/index.ts`](https://github.com/unset-sh/unset/blob/ee241561287d51af5bc68b94f2848eb3de849909/apps/api/src/modules/profile/index.ts) validates the request and requires the caller’s session and profile-update permission before calling `ProfilesPort.edit`.
3. [`domains/profile/operations.ts`](https://github.com/unset-sh/unset/blob/ee241561287d51af5bc68b94f2848eb3de849909/apps/api/src/domains/profile/operations.ts) checks the edit and preserves fields it does not change. If the profile lacks a generated avatar, it attempts to draw and upload one; that failure does not discard the name edit.
4. [`adapters/atproto/pds/profile-store.ts`](https://github.com/unset-sh/unset/blob/ee241561287d51af5bc68b94f2848eb3de849909/apps/api/src/adapters/atproto/pds/profile-store.ts) writes `sh.unset.actor.profile/self` with a compare-and-swap. A concurrent change returns `conflict` rather than overwriting it; unavailable authorization or PDS access refuses the operation.

A new product operation follows those responsibilities: route and presentation in web, transport validation in API modules, product rules in domains, and external access in adapters. `apps/api/src/main.ts` wires the implementations to their contracts. The [framework map](stack.md#framework-layout-and-project-conventions) distinguishes upstream conventions from Unset’s own boundaries.

## Check a change

Use the affected app or package guide for its checks. The repository-wide `bun run check` also covers formatting, lint, boundaries, generated contracts, workspace checks and tests. It requires installed dependencies and prepared disposable services; the [deployment guide](https://github.com/unset-sh/unset/blob/ee241561287d51af5bc68b94f2848eb3de849909/deploy/README.md#run-the-real-pds-check) distinguishes the standard checks from the separately prepared real-PDS scenario.
