# AGENTS.md: packages/lexicons

Read the [root instructions](../../AGENTS.md). This package owns the `sh.unset.*` schemas and their generated code.

## Rules

- Read the official [lex-schema](../../.agents/skills/lex-schema/SKILL.md) and [lex-data](../../.agents/skills/lex-data/SKILL.md) skills for schemas, validation and data encoding. Use [lex-setup](../../.agents/skills/lex-setup/SKILL.md) for generation/setup guidance and [lex-client](../../.agents/skills/lex-client/SKILL.md) for client-library guidance. Their Bluesky repository paths and package scripts are upstream examples: map them to this package and its Bun commands. Apps import through `@unset-sh/lexicons`; the existing dependency boundary keeps `@atproto/lex-*` imports here.
- The current workflow commits `src/generated/` and `types/` and checks them for drift. Use `bun run generate` and `bun run check` here. The API currently uses `@atproto/api`; adopting `@atproto/lex-client` is a client migration, not a consequence of installing its skill. Missing upstream style-guide/sibling-skill links should be looked up in the pinned upstream repository, not treated as local paths.
- AT Protocol contracts use Lexicon and XRPC. Do not replace them with a parallel REST schema or expose provider details through unrelated product interfaces.
- Use the installed `@atproto/lex-builder` and schema packages, following the matching official documentation. Preserve the current generator and drift checks; never hand-edit generated output.
- A breaking schema change needs a new NSID. Check actual PDS and client consumers, record compatibility implications and keep user data portable.
- Preserve each schema's licence and upstream notices; organisation rules identify lexicon schemas as MIT. Do not relicense existing work.
- Keep public records separate from private application state. Include realistic bounds and validation, and avoid copying sensitive records into fixtures.
- Local generation does not authorize network publication. Preserve the organisation's publication gate and document any pending mirror/publication step rather than claiming it completed.

## Verification

From this folder, `bun run generate` intentionally regenerates code after a schema edit. `bun run check` checks types and generated-file drift. Run affected API consumers and contract tests from the repository root before completing a contract change.
