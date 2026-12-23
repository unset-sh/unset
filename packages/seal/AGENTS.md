# Seal package

Apply the [root instructions](../../AGENTS.md). This package owns seal: AES-256-GCM encryption, bound to a column and a
row, for secrets an app stores in Postgres and reads back. New values are JWE compact tokens made by `jose`
(`src/jwe.ts`, `createJweSealer`: `alg` `dir`, `enc` `A256GCM`, protected header exactly `{alg, enc, kid, ctx}` with
`ctx` the base64url SHA-256 of the seal context); the JWE sealer still opens the older `s1` envelopes, and
`resealColumn` moves a column onto JWE under the active key. `createSealer` (`s1`) stays only for the chat door until
its rows move too. The API seals its OAuth state, sessions and community grants, and names each key by its own hash
(`Keyring.namedByKey`), so a wrong key reads as a missing one;
the chat door seals each browser's storage lock key. Each process has its own keyring (`SEAL_KEYRING_FILE`). It also
seals to a public key (`src/box.ts`, the `b1` box) for values the sealing process must never read back, such as the
API's evidence packages: only the offline holder of the private key opens them.

Use `api-engineer` for its callers and `code-security-reviewer` for any change to the format or what `unseal`
accepts, through the [specialist guide](../../.agents/specialists/README.md).

## Local rules

- The `s1`, JWE and `b1` formats, the additional-data labels and the known answers in `src/seal.test.ts`,
  `src/jwe.test.ts` and `src/box.test.ts` never change: stored values depend on them. `jweUnder` relies on the JWE
  header's field order, so that order never changes either.
- `jwe` is never a key id, in any keyring, for good: the API writes `s1.jwe.` where a release before the JWEs looks for a
  sealed value, and that release must find no such key. `parseKeyring` refuses it.
- A server process loads only a box's public key; `boxPrivateKey` and `openSealed` are for the offline opener. A new format is a new version prefix or a new JWE `alg`/`enc` pair.
- A context comes only from `sealContext`, and each app names its columns in its own registry (the API's
  `libs/postgres/sealed-columns.json`, which also lists the door's).
- No value, key or context in an error or log line.
- A JWE (`dir`) encrypts under the key-encryption key itself with a random 96-bit IV, so one key may seal at most
  2^32 values (NIST SP 800-38D); `seal.count_by_kid` shows how close a kid is, and the key is rotated long before.

## Completion checks

Run `bun run check` here for types and `bun test packages/seal` from the repository root, then the API's check.
