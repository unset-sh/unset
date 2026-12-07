# Plugin SDK package

Apply the [root instructions](../../AGENTS.md). This package owns the contract between Core and a plugin's backend:
the types a backend is given (`index.ts`) and `run.js`, which each plugin image runs as `/core/run.js`. The API's
plugins domain and the plugin runner take `OperationResult` and `RunOutcome` from here, so the shapes live once.

## Local rules

- A change to `Backend`, `Core`, `OperationResult` or `RunOutcome` changes what released plugins rely on: keep it
  compatible, or raise the Core contract number (`CORE_CONTRACT` in the API's plugins domain).
- `run.js` trusts nothing it reads and Core trusts nothing it writes (apps/plugin-runner).

## Completion checks

Run `bun run check` here, then the plugin runner's and the API's checks.
