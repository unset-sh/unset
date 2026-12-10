# Seal package

Apply the [root instructions](../../AGENTS.md). This package owns seal: AES-256-GCM envelope encryption, bound to a
column and a row, for secrets an app stores in Postgres and reads back. The API seals its OAuth state and sessions;
the chat door seals each browser's storage lock key. Each process has its own keyring (`SEAL_KEYRING_FILE`). It also
seals to a public key (`src/box.ts`, the `b1` box) for values the sealing process must never read back, such as the
API's evidence packages: only the offline holder of the private key opens them.

Use `api-engineer` for its callers and `code-security-reviewer` for any change to the format or what `unseal`
accepts, through the [specialist guide](../../.agents/specialists/README.md).

## Local rules

- The `s1` and `b1` formats, the additional-data labels and the known answers in `src/seal.test.ts` and
  `src/box.test.ts` never change: stored values depend on them.
- A server process loads only a box's public key; `boxPrivateKey` and `openSealed` are for the offline opener. A new format is a new version prefix.
- A context comes only from `sealContext`, and each app names its columns in its own registry (the API's
  `adapters/postgres/sealed-columns.json`, which also lists the door's).
- No value, key or context in an error or log line.

## Completion checks

Run `bun run check` here for types and `bun test packages/seal` from the repository root, then the API's check.
