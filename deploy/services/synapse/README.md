# Synapse and MAS

unset.cc chat's Matrix homeserver (Synapse 1.165.0) and its sign-in service (MAS 1.30.0, `deploy/services/mas`).
Federation, registration, guests, the user directory, search, media and link previews are off. Every room is a
Megolm-encrypted direct message between two people; the room policy module (`apps/chat-server-policy`) refuses
everything else.

## The room policy

- A room is created only as `{preset: trusted_private_chat, is_direct: true, invite: [one user]}`, and gets Megolm
  `m.room.encryption` (`encryption_enabled_by_default_for_room_type: all`). No plain room, no retention.
- No message before the request is accepted: messages and reactions are refused until both people have joined.
- Only `m.room.encrypted` with exactly Megolm's keys, a reply to a message in the room, a reaction with one of the
  eight quick reactions, and a redaction of one's own message or reaction. No state after creation.
- Never a third person in a room.
- A membership event carries only `membership`, `is_direct: true` and the global profile's `displayname` and
  `avatar_url`: no `reason` or other text on an invite, join or leave.
- Message requests: `rc_invites.per_issuer` lets one person send 10 at once, then one every 10 minutes; an account
  younger than 7 days sends at most 10 in any 24 hours (the module).

No MSC3814 offline device: `experimental_features` is absent.

## Addresses

| What                            | Address                    | Network      |
| ------------------------------- | -------------------------- | ------------ |
| Synapse client API              | `http://synapse:8008`      | `chat`       |
| Synapse's push to the chat door | `http://10.250.38.19:8090` | `chat`       |
| MAS for Synapse                 | `http://mas:8080`          | `chat-mas`   |
| MAS admin API and its token     | `http://mas-admin:8081`    | `chat-admin` |

The chat door must take `ipv4_address: 10.250.38.19` on `chat`: Synapse's pusher whitelist (`ip_range_whitelist`)
takes addresses, not names. The whitelist cannot limit the port, so the door answers notify on its count port only.

MAS's one client is chat-admin: `client_id` `01M7XSE66CYPNSDBAK0KZR45NM`, `client_secret_basic`, secret in
`mas_chat_admin_client_secret`, scope `urn:mas:admin` by `client_credentials` at `http://mas-admin:8081/oauth2/token`.
A session is a personal session (`POST /api/admin/v1/personal-sessions`, scope
`urn:matrix:client:api:* urn:matrix:client:device:<id>`).

## Run it

Locally: `deploy/environments/local/new-secrets.sh`, then
`docker compose -f deploy/environments/local/compose.yaml up -d synapse mas`.

The policy tests use the root `compose.yaml`, which runs the same image and config with local-only values:

```sh
docker compose --profile chat up -d --build synapse mas
SYNAPSE_URL=http://127.0.0.1:8008 MAS_ADMIN_URL=http://127.0.0.1:8081 \
MAS_CLIENT_ID=01M7XSE66CYPNSDBAK0KZR45NM MAS_CLIENT_SECRET=local-only-mas-client-secret \
bun test apps/chat-server-policy
```

Two members chatting end to end (the chat page's `matrix/` adapter on the real Rust crypto, sessions minted by
chat-admin's commands) runs against the same profile, with `MAS_TOKEN_URL=http://127.0.0.1:8081/oauth2/token` added
to the variables above: `bun test apps/chat/test`. Neither suite is part of `bun run check`.

## Not checked

- Trivy has not scanned the image: it is not installed on the machine that built it (2026-12-02). No waiver exists.
- The local environment was validated with `docker compose config` only, not started.
