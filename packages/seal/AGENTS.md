# Seal package

Apply the [root instructions](../../AGENTS.md). This package owns seal: AES-256-GCM envelope encryption, bound to a
column and a row, for secrets an app stores in Postgres and reads back. The API seals its OAuth state and sessions;
the chat door seals each browser's storage lock key. Each process has its own keyring (`SEAL_KEYRING_FILE`).

Use `api-engineer` for its callers and `code-security-reviewer` for any change to the format or what `unseal`
accepts, through the [specialist guide](../../.agents/specialists/README.md).

## Local rules

- The `s1` format, the additional-data labels and the known answer in `src/seal.test.ts` never change: stored values
  depend on them. A new format is a new version prefix.
- A context comes only from `sealContext`, and each app names its columns in its own registry (the API's
  `adapters/postgres/sealed-columns.json`, which also lists the door's).
- No value, key or context in an error or log line.

## Completion checks

Run `bun run check` here for types and `bun test packages/seal` from the repository root, then the API's check.
