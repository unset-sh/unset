# Plugin contract package

Apply the [root instructions](../../AGENTS.md). This package owns what Core and a plugin package agree on: the Core
operations a plugin may call and the grant each needs (`operations.ts`), and the manifest a package states and how Core
reads it (`manifest.ts`). The API's plugins domain checks calls and installations against it; the broker, run tokens
and installations stay in the API. It is MIT, like the SDK that plugin authors build on it.

## Local rules

- An operation, once released, never changes: a breaking change is a new operation beside it.
- A change to `Manifest` or `parseManifest` changes what released packages rely on: keep it compatible, or raise
  `CORE_CONTRACT`.

## Completion checks

Run `bun run check` here, then the API's and the plugin runner's checks.
