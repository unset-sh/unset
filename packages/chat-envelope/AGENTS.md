# Chat envelope package

Apply the [root instructions](../../AGENTS.md). This package owns the signed envelope the chat services pass each
other: the API's commands and tickets and the door's commands, which the door, the API and Synapse's ticket login
(apps/chat-server-policy, in Python) check (private chat, after old
ADR 0093 in `Undefined6799/unset`).

Use `api-engineer` for its callers and `code-security-reviewer` for any change to what `verifyEnvelope` accepts,
through the [specialist guide](../../.agents/specialists/README.md).

## Local rules

- A token is a JWT signed with `jose`'s `SignJWT` and checked with its `jwtVerify` (its one runtime dependency, the
  version better-auth already brings) with WebCrypto Ed25519 keys, `alg` `Ed25519` (RFC 9864). The protected header
  is exactly `{alg, kid}`, so the key id is signed. No claim check is written by hand where `jwtVerify` has an option.
- A body is flat: strings and safe integers, and no `kid` of its own.
- `verifyEnvelope` checks the key, signature, audience, `exp` and `nbf` through `jwtVerify`, then the flat shape and
  a lifetime of at most 60 s, which `jwtVerify` cannot check without `iat`. Single use (`jti`) is the
  receiver's job, recorded before it acts.

## Completion checks

Run `bun run check` here for types and `bun test packages/chat-envelope` from the repository root, then the door's
and the API's chat tests, and `apps/chat-server-policy`'s against Synapse when the token form changes.
