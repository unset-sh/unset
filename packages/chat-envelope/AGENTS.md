# Chat envelope package

Apply the [root instructions](../../AGENTS.md). This package owns the signed envelope the chat services pass each
other: the API's commands and tickets, the door's commands, and chat-admin's check of both (private chat, after old
ADR 0093 in `Undefined6799/unset`).

Use `api-engineer` for its callers and `code-security-reviewer` for any change to what `verifyEnvelope` accepts,
through the [specialist guide](../../.agents/specialists/README.md).

## Local rules

- WebCrypto Ed25519 only, and no runtime dependency: the API, the door and chat-admin all load it.
- A body is flat: strings and safe integers, signed over its JCS (RFC 8785) bytes, with `kid` inside the signature.
- `verifyEnvelope` checks the key, signature, audience and a lifetime of at most 60 s. Single use (`jti`) is the
  receiver's job, recorded before it acts.

## Completion checks

Run `bun run check` here for types and `bun test packages/chat-envelope` from the repository root, then chat-admin's
tests.
