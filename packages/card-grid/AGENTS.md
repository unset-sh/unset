# Card grid package

Apply the [root instructions](../../AGENTS.md). This package owns the card board's rules that web and the API share:
the desktop board's columns (`COLUMNS`) and each kind of card's size limits (`CARD_TYPES`). Background:
[the card grid format decision](../lexicons/docs/decisions/0001-card-grid-format.md).

Use `api-engineer` for the API's use of these rules and `svelte-file-editor` or `test-engineer` for web's, through the
[specialist guide](../../.agents/specialists/README.md).

## Local rules

- These are Unset's rules, not the record's: `sh.unset.actor.page#gridPlace` sets no limit, so another app may size
  cards its own way.
- Readers clamp a stored layout outside the limits (`clampedSize`) and never refuse it. The API refuses to save a layout
  that changes a card to one outside them (`fitsBoard`); it never clamps on write.
- Keep the package pure: no runtime dependencies, no I/O, no framework or vendor import.
- Packing and arranging the board still live in [apps/web/src/lib/card-board](../../apps/web/src/lib/card-board) until
  a second consumer needs them here.

## Completion checks

Run `bun run check` here for types and `bun test packages/card-grid` from the repository root, then the affected web
card-board tests and the API's profile domain tests.
