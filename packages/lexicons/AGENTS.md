# Lexicon package

Apply the [root instructions](../../AGENTS.md). This package owns `sh.unset.*` schemas and generated code.

Use `atproto-engineer` for delegated schema, identifier, XRPC or PDS-compatibility work.
See the [specialist guide](../../.agents/specialists/README.md) for ownership and completion handoffs.

## Task routing

Tool names and profiles refer to [the installed catalog](../../.agents/tools/README.md) and [profile files](../../.agents/tools/profiles/). Use the smallest relevant tool set; optional MCP profiles require client activation and any stated authentication. Run launcher commands from the repository root.

| When                                                            | Read                                                   | Tools when needed                                                                                                                                         |
| --------------------------------------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Changing generation, manifests or resolvers                     | [lex-setup](../../.agents/skills/lex-setup/SKILL.md)   | Installed package generator through `bun run generate`; `bun run check` detects drift.                                                                    |
| Defining schemas or validating/consuming generated schema types | [lex-schema](../../.agents/skills/lex-schema/SKILL.md) | Package schema/type checks and API consumer tests; Serena research for uses.                                                                              |
| Encoding CIDs, blobs, bytes, CBOR, DIDs, AT URIs or dates       | [lex-data](../../.agents/skills/lex-data/SKILL.md)     | Package validation tests and official protocol references; no AT Protocol MCP is configured.                                                              |
| Implementing or reviewing an XRPC client                        | [lex-client](../../.agents/skills/lex-client/SKILL.md) | Existing API adapter tests and official XRPC references. Context7 only after those leave a version question unanswered. No client migration is automatic. |

Map upstream repository paths/scripts to this package's installed versions and Bun commands.
Resolve missing upstream style-guide/sibling references in the pinned upstream repository.
The API currently uses `@atproto/api`; installing client guidance does not authorize a client migration.

## Local rules

- AT Protocol contracts use Lexicon and XRPC. Apps consume `@unset-sh/lexicons`; the dependency boundary keeps `@atproto/lex-*` imports here.
- Change source schemas and regenerate `src/generated/` and `types/` through the existing generator. Keep generated output committed and drift-checked, never hand-edited.
- A breaking schema change needs a new NSID. Check PDS/client consumers and record compatibility and data-portability implications.
- Preserve schema licences and upstream notices; organisation policy identifies Lexicon schemas as MIT.
- Keep public records separate from private app state. Specify realistic bounds and validation; fixtures contain synthetic data.
- Generation is local. Network publication/mirroring retains its separate approval gate; report pending publication accurately.

## Completion checks

Run `bun run generate` here after schema edits, then `bun run check` for types and generated-file drift.
Run affected API consumers and contract tests before completing a contract change.
