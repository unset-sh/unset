# Plugin contract package

Apply the [root instructions](../../AGENTS.md). This package owns what Core and a plugin package agree on: the Core
operations a plugin may call and the events Core runs it for, with the grant each needs and the sentence the member agrees to (`operations.ts`), and
the manifest a package states and how Core reads it (`manifest.ts`). Each operation and the manifest are lexicons in
`lexicons/sh/unset/plugin/`, generated through `packages/lex`; this package adds what is Unset's own, keyed by NSID.
The API's plugins domain answers the operations it serves; the broker, run tokens and installations stay there. It is
MIT, like the SDK that plugin authors build on it.

## Local rules

- An operation's lexicon never changes once released: a breaking change is a new NSID beside it.
- A change to `Manifest` or `parseManifest` changes what released packages rely on: keep it compatible, or raise the
  major `CORE_VERSION`.
- An operation the API does not serve yet stays out of its `SERVED` list, so Core refuses a package that asks for it.

## Completion checks

Run `bun run check` here, then `packages/lex`'s, the API's and the plugin runner's checks.
