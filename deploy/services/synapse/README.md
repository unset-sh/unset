# Synapse

unset.cc chat's Matrix homeserver (Synapse 1.165.0). Federation, registration, passwords, guests, the user directory,
search, media and link previews are off. Every room is a Megolm-encrypted direct message between two people; the room
policy module (`apps/chat-server-policy`) refuses everything else.

## Sign-in

No MAS and no admin credential. The only login types, and the only user-interactive auth stages, are the module's
(`ticket_login.py`), each taking a ticket the API signed (Ed25519, single use, at most 65 s ahead):

- `org.unset.door`: a browser's sign-in from the chat door, the API's ticket inside the door's envelope, for the
  device id the door chose. The first sign-in makes the account.
- `org.unset.ticket`: the API's own server ticket, with which it ends a device (a sign-in on it, then `/logout`), ends
  every device (`/delete_devices`) or deletes the account (`/account/deactivate` with `erase`), and passes a
  cross-signing reset's user-interactive auth.

Each ticket's jti is burnt in the module's table `unset_chat_ticket_jti` in Synapse's database. Every session ends
`session_lifetime` (24 hours) after its sign-in, refreshed or not; an expired token is refused with `soft_logout` and
its device and keys stay, so the door's next sign-in on the same device finds them. The module reads the API's and
the door's raw Ed25519 public keys from the configs `chat_ticket_public_key` and `chat_door_public_key`.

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

| What                            | Address                    | Network |
| ------------------------------- | -------------------------- | ------- |
| Synapse client API (door, API)  | `http://synapse:8008`      | `chat`  |
| Synapse's push to the chat door | `http://10.250.38.19:8090` | `chat`  |

The chat door must take `ipv4_address: 10.250.38.19` on `chat`: Synapse's pusher whitelist (`ip_range_whitelist`)
takes addresses, not names. The whitelist cannot limit the port, so the door answers notify on its count port only.
The edge must route only `/_matrix/client/*` from the internet, never `/_synapse/*`.

## Run it

Locally: `deploy/environments/local/new-secrets.sh`, then
`docker compose -f deploy/environments/local/compose.yaml up -d synapse`.

The tests use the root `compose.yaml`, which runs the same image and config with local-only values and keys, and a
second Synapse whose sessions end after 90 seconds (`apps/chat-server-policy/test/compose.yaml`):

```sh
docker compose --profile chat up -d --build synapse
docker compose -f apps/chat-server-policy/test/compose.yaml up -d
SYNAPSE_URL=http://127.0.0.1:8008 SYNAPSE_EXPIRY_URL=http://127.0.0.1:8009 bun test apps/chat-server-policy
```

Two members chatting end to end (the chat page's `matrix/` adapter on the real Rust crypto, signed in as the door
signs them in) and a session that expires and comes back on the same device run against the same two:
`SYNAPSE_URL=… SYNAPSE_EXPIRY_URL=… bun test apps/chat/test`. Neither suite is part of `bun run check`.

## Not checked

- Trivy has not scanned the image: it is not installed on the machine that built it (2026-12-02). No waiver exists.
- The local environment was validated with `docker compose config` only, not started.
