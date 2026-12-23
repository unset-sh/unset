# Plugin SDK package

Apply the [root instructions](../../AGENTS.md). This package owns the contract between Core and a plugin's backend:
the types a backend is given (`index.ts`), and `testing.ts`, the fake Core plugin tests and the runner's
`src/dev.ts` use, which answers as the API's plugins domain does. The API's
plugins domain and the plugin runner take `OperationResult` and `RunOutcome` from here, so the shapes live once. It is
MIT, like the contract, so plugin authors may license their plugins as they choose. `cli.ts` is its `unset-plugin` bin
(`validate <folder>`, which runs the contract's `checkPlugin`).

## Local rules

- A change to `Backend`, `Core`, `OperationResult` or `RunOutcome` changes what released plugins rely on: keep it
  compatible, or raise the major `CORE_VERSION` (packages/plugin-contract).
- When the API's plugins broker changes how it answers an operation, change `fakeCore` to match.
  `apps/api/src/app-tests/plugin-sdk.integration.test.ts` runs one list of calls through both and compares the answers.

## Completion checks

Run `bun run check` here, then the plugin runner's and the API's checks.
