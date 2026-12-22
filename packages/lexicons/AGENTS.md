# Lexicon package

Apply the [root instructions](../../AGENTS.md). This package owns `sh.unset.*` schemas and generated code.

Use `atproto-engineer` for delegated schema, identifier, XRPC or PDS-compatibility work.
See the [specialist guide](../../.agents/specialists/README.md) for ownership and completion handoffs.

## Task routing

| When                                                            | Read                                                   | Tools when needed                                                                                        |
| --------------------------------------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| Changing generation, manifests or resolvers                     | [lex-setup](../../.agents/skills/lex-setup/SKILL.md)   | Installed package generator through `bun run generate`; `bun run check` generates and type-checks.       |
| Defining schemas or validating/consuming generated schema types | [lex-schema](../../.agents/skills/lex-schema/SKILL.md) | Package schema/type checks and API consumer tests; Serena research for uses.                             |
| Encoding CIDs, blobs, bytes, CBOR, DIDs, AT URIs or dates       | [lex-data](../../.agents/skills/lex-data/SKILL.md)     | Package validation tests and official protocol references; no AT Protocol MCP is configured.             |
| Implementing or reviewing an XRPC client                        | [lex-client](../../.agents/skills/lex-client/SKILL.md) | The API's [client files](../../apps/api/docs/libs.md) and official XRPC references; spaces wait for N22. |

Map upstream repository paths/scripts to this package's installed versions and Bun commands.
Resolve missing upstream style-guide/sibling references in the pinned upstream repository.
The API uses `@atproto/lex-client` for public records and files, and `@atproto/api` for the rest until N22.

## Local rules

- AT Protocol contracts use Lexicon and XRPC. Apps consume `@unset-sh/lexicons`, and `/atproto` for `com.atproto.*` calls; no other package imports `@atproto/lex-*`, and in the API only `libs/atproto` imports the client.
- Change source schemas and regenerate `src/gen/` and `types/` through the existing generator. Generated output is git-ignored, written by `bun run generate` (root, `check`, `build` and the app images) and never hand-edited.
- Reuse before you define ([0020](../../docs/decisions/0020-core-uses-community-lexicons.md)). Core always uses the
  protocol's own lexicons (`com.atproto.*`) and never defines a lexicon or field that does what one of them does.
  Beyond those, core reuses only community lexicons: [Lexicon Community](https://lexicon.community)
  (`community.lexicon.*`) and [Standard.site](https://standard.site) (`site.standard.*`, long-form posts). Lexicons
  that belong to one app, such as Bluesky's `app.bsky.*`, come in only through add-ons that work with that app.
  Assess a lexicon before adopting it: who maintains it, how many apps write it and whether it is still updated; put
  that in the PR. Other lists, such as [awesome-lexicons](https://github.com/lexicon-community/awesome-lexicons), are
  leads for Alex to approve, not approved sources. Define an `sh.unset.*` schema only when none fits, say why in the
  PR, and consider proposing it to the Lexicon Community.
- A breaking schema change needs a new NSID. Check PDS/client consumers and record compatibility and data-portability implications.
  `bun scripts/lexicon-compat.ts` (root check and CI) fails one against `scripts/lexicon-compat.baseline.json`; after an
  allowed change, `bun scripts/lexicon-compat.ts --update` records the new shapes. A break that must ship anyway (a
  lexicon never published) needs an `accepted` entry there with its reason.
- Preserve schema licences and upstream notices; organisation policy identifies Lexicon schemas as MIT.
- Keep public records separate from private app state. Specify realistic bounds and validation; fixtures contain synthetic data.
- Generation is local. Network publication/mirroring retains its separate approval gate; report pending publication accurately.

## Completion checks

Run `bun run generate` here after schema edits, then `bun run check` for types.
Run affected API consumers and contract tests before completing a contract change.
