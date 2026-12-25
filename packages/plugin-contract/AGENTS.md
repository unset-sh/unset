# Plugin contract package

Apply the [root instructions](../../AGENTS.md). This package owns what Core and a plugin package agree on: the Core
operations a plugin may call and the events Core runs it for, with the grant each needs and the sentence the member agrees to (`operations.ts`), and
the manifest a package states and how Core reads it (`manifest.ts`). Each operation and the manifest are lexicons in
`packages/lexicons/lexicons/sh/unset/plugin/`, generated through `packages/lexicons`; this package adds what is Unset's own, keyed by NSID.
The API's plugins domain answers the operations it serves; the broker, runs and installations stay there. It is
MIT, like the SDK that plugin authors build on it.

## Local rules

- An operation's lexicon never changes once released: a breaking change is a new NSID beside it.
- A change to `Manifest` or `parseManifest` changes what released packages rely on: keep it compatible, or raise the
  major `CORE_VERSION`.
- A lexicon in `packages/lexicons/lexicons/sh/unset/plugin` says what a call or an event takes and answers. Its row in
  `operations.ts` offers it to plugins, with the grant it needs and its consent sentence; without a row no plugin can use
  it, and `operations.test.ts` fails. A grant is the NSID after `sh.unset.plugin.` in snake case
  (`event.profileChanged` is `event_profile_changed`).
- Every call has a JSON output, an empty object when it has nothing to say; the type check refuses a row without one.
  Core gives a plugin only an answer that fits it (`isOutput`).
- `LIMITS` is what Core allows every plugin; the API reads its limits from it.

## Completion checks

Run `bun run check` here, then `packages/lexicons`'s, the API's and the plugin runner's checks.
