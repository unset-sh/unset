# chat-admin

Apply the [root instructions](../../AGENTS.md). This app is the only holder of the MAS admin credential. It runs three
fixed commands (`src/commands.ts`): `create_account`, `mint_session` and `revoke_session`, each only from a signed, single-use, short-lived envelope (`@unset-sh/chat-envelope`). The design is the
private chat plan Alex approved on 2026-12-02, after old ADR 0093 in `Undefined6799/unset`.

Use `api-engineer` for its commands, `platform-engineer` for its image and Compose service and
`code-security-reviewer` for any change to what it accepts, through the
[specialist guide](../../.agents/specialists/README.md).

## Local rules

- Only the API (key id `api`: account commands) and the door (key id `door`: sessions) may sign; `COMMANDS` names
  which. Widening a signer's commands is a security change: ask first.
- The door never names whom a session is for: `mint_session` carries the API's sign-in ticket (audience
  `chat-door`, checked with `CHAT_TICKET_PUBLIC_KEY`, exactly a ticket's fields), whose jti is burnt here too, and the
  member is its `localpart`. `revoke_session` ends a session only when MAS says it acts as the named member.
- The minted session's scope is the constant `sessionScope`, never a caller's value, and `expires_in` is always sent.
- MAS is called from `src/mas.ts` alone, with a 5 s timeout each (`.dependency-cruiser.cjs`, and eslint's
  `no-restricted-globals` for `fetch`). Nothing else leaves the process.
- A jti is written to the file with an fsync before the command acts (`src/jti.ts`); the quotas are per process.
  Both assume one replica.
- No localpart, device id, session id, token or jti in a log line, an error or a response other than the mint's.
- It listens only over mutual TLS outside dev and test, on an internal network with the API, the door and MAS's
  admin listener; nothing routes to it from the internet.

## Completion checks

Run `bun run check` here (types, boundaries and unit tests). With the root compose `chat` profile running, run
`bun test ./apps/chat-admin/test` from the repository root for the MAS integration test. After a Dockerfile change,
build the image from the root: `docker build -f apps/chat-admin/Dockerfile .`.
