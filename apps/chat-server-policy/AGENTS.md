# chat-server-policy

Apply the [root instructions](../../AGENTS.md). This folder is the Synapse 1.165.0 image (`Dockerfile`, hash-pinned
`requirements.txt`) and its module, `unset_chat_policy`: every room is a Megolm-encrypted direct message between two
people, a new account sends few message requests, and the only way in is a ticket the API signed (`TicketLogin`). The
rules are listed in [deploy/services/synapse/README.md](../../deploy/services/synapse/README.md); the design is the private chat plan
(`.agents/artifacts/private-chat/design.md`).

Use `platform-engineer` for the image and the module, and `code-security-reviewer` for any change to what the module
accepts, through the [specialist guide](../../.agents/specialists/README.md).

## Local rules

- The module is Python, standard library and PyNaCl (Synapse's own pinned dependency) only: the one written exception
  to TypeScript everywhere. It is not a Bun workspace and has no Python test runner; its tests are black-box from Bun
  in `test/`.
- It is an allowlist that fails closed. Use only Synapse 1.165.0's documented module callbacks and `ModuleApi`; name
  the callback doc in the module docstring.
- Prefer a Synapse setting (`homeserver.yaml`) to module code: `rc_room_creation` limits everyone's requests; the module
  adds only what no setting reaches, the young-account cap and the pending requests per person asked.
- A new or upgraded package goes into `requirements.in`, then `requirements.txt` with every hash.

## Completion checks

From the repository root, with the root compose `chat` profile running, rebuild after any change here and run the
tests (variables as in the Synapse README):

```sh
docker compose --profile chat up -d --build synapse
docker compose -f apps/chat-server-policy/test/compose.yaml up -d
SYNAPSE_URL=http://127.0.0.1:8008 SYNAPSE_EXPIRY_URL=http://127.0.0.1:8009 bun test apps/chat-server-policy
```

Then `bun run format` and `bun fmt --check`.
