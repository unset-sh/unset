# Synapse

unset.cc chat's Matrix homeserver (Synapse 1.165.0). Federation, registration, passwords, guests, the user directory,
search, link previews and thumbnails are off. Media holds the chat page's encrypted attachments only ("Media" below). Every room is a Megolm-encrypted direct message between two people; the room
policy module (`apps/chat-server-policy`) refuses everything else.

## Sign-in

No MAS and no admin credential. The only login types, and the only user-interactive auth (UIA) stages, are the
module's (`ticket_login.py`), each taking a ticket the API signed (Ed25519, single use, at most 65 s ahead):

- `org.unset.door`: a browser's sign-in from the chat door, the API's ticket inside the door's envelope, for the
  device id the door chose. The first sign-in makes the account. It takes `session: "login"` only, which no UIA
  session can be, so a door envelope passes no UIA at all.
- `org.unset.reset`: "Start setup again". The door's envelope around a ticket gated `reset` (an unset.sh passkey
  assertion made for that hop), which passes the UIA of `POST /keys/device_signing/upload` and nothing else, and
  only while the member has no live key backup and no `m.secret_storage.default_key` account data (read from
  `e2e_room_keys_versions` and `account_data` in Synapse's database, with the UIA session from `ui_auth_sessions`).
- `org.unset.erase`: the API's erase ticket (its own key, role `erase`), which passes the UIA of `POST
/account/deactivate` and nothing else: the module reads the UIA session it names from `ui_auth_sessions`.
- `org.unset.force_reset`: a member who lost both their recovery key and every chat passkey starts over. The door's
  envelope around the API's ticket signed with the erase key (role `erase`, exactly `localpart` and `cmd`
  `force_reset`). The API signs it only with an unset.sh step-up made for that hop and puts a notice in the member's
  inbox; the door wraps it only for the member whose step-up ticket it just redeemed. It passes the UIA of `POST
/keys/device_signing/upload` and nothing else, whatever the vault holds. It replaces the identity only: the old key
  backup versions and the vault's account data stay on the server.

The API's server ticket (role `api`) is no login type. The API trades it at `POST /_synapse/client/unset/server-login`
for a two-minute `m.login.token`, which `/login` takes and UIA does not, and signs in with that to make an account or
end a device (a sign-in on it, then `/logout`; ending every device is that for each).

The UIA rule: a cross-signing reset takes a reset ticket, and only for an account with no vault key and no key
backup, an identity nothing was ever locked under, or a force_reset ticket; deactivation takes an erase ticket;
nothing else passes UIA, so a device deletion is refused (the API ends devices with `/logout`). So once a member has a
vault, only the erase key inside the door's envelope resets their cross-signing, and the API signs that only after a
step-up made for the hop: not the API's keys alone, not the door alone. Nothing in the module deletes a key backup. The door checks the same two
facts with the member's token before it gives the page a reset envelope (apps/chat-door `resetAuth`).

A key reset is instant: a stolen unset.sh session plus one confirmation (a passkey, an authenticator or backup code,
or an email code) can replace the chat identity at once. Partners are warned of the key change and can verify by
emoji or numbers. The member hears of it in the inbox of every other session, which the requesting session cannot see
or dismiss for a day, and by email only at a security address proven at least a day before.

What is left: Synapse itself, or anyone with its database, can still replace a member's keys (deleting the vault rows
first, as `apps/chat/test/two-members.test.ts` does). The chat page then holds every partner's sending until they
accept the new key (`apps/chat`), and past history stays sealed under the old keys.

Each ticket's jti is burnt in the module's table `unset_chat_ticket_jti` in Synapse's database. Every session ends
`session_lifetime` (24 hours) after its sign-in; an expired token is refused with `soft_logout` and its device and
keys stay, so the door's next sign-in on the same device finds them. The module reads the API's ticket and erase keys'
and the door's raw Ed25519 public keys from the configs `chat_ticket_public_key`, `chat_erase_public_key` and
`chat_door_public_key`. Each file holds one key, base64url, or two comma-separated while one replaces the other; a
token's kid is its role and the first 8 hex of the SHA-256 of its raw public key (packages/chat-envelope `keys.ts`).

The vault archive (`sh.unset.chat.archived_vaults`) is the only copy of an old recovery key's vault. The door appends
to it: `POST /_synapse/client/unset/archive-vault` with its envelope (role `door`, exactly `localpart` and `cmd`
`archive_vault`), and the module reads the current vault itself and adds it unless an equal entry is there. Only the
API empties it, after deleting every backup version below the current one by number ("Delete my message history").

## The room policy

- A room is created only as `{preset: trusted_private_chat, is_direct: true, invite: [one user]}`, and gets Megolm
  `m.room.encryption` (`encryption_enabled_by_default_for_room_type: all`). No plain room, no retention.
- A request carries one intro and nothing else before it is accepted: while the invitee is only invited, the inviter
  may send one `m.room.encrypted` event, bare Megolm (no relation) with at most 2400 characters of ciphertext, about
  500 characters of text, which the chat page's field also caps. A second one, a reply, a reaction, or anything from
  the invitee is refused; everything else waits until both people have joined. The module looks for an earlier
  encrypted event inside Synapse's per-room send lock, so two sends at once cannot both be first. The intro is
  end-to-end encrypted like any message: matrix-js-sdk shares its Megolm key with invited members unless history is
  `joined` (`Room.shouldEncryptForInvitedMembers`), and nothing goes in an invite `reason` or stripped state.
- The invitee reads the intro before joining at `GET /_synapse/client/unset/intro?room_id=` with their chat token:
  the module answers only the room's invitee, with the joined inviter's first encrypted event, unredacted, as stored,
  or 404. Synapse's own client API shows an invitee no room event under `shared` history (`/messages` and `/context`
  check membership or peeking), and their sync's invite carries no event id to anchor on (MSC4319). Chosen over an Olm
  to-device intro, which no Synapse module callback sees, so the server could neither count nor cap it; the edge
  passes any `m.room.encrypted` to-device message, and the page shows none as an intro.
- Only `m.room.encrypted` with exactly Megolm's keys, a reply to a message in the room or a reference to one (the
  partner verification's `m.key.verification.*` events, which the chat page sends encrypted), a reaction with one of
  the eight quick reactions, and a redaction of one's own message or reaction. No state after creation.
- Never a third person in a room.
- A membership event carries only `membership`, `is_direct: true` and the global profile's `displayname` and
  `avatar_url`: no `reason` or other text on an invite, join or leave.
- Who can be asked: any member with chat can receive a message request, whatever their page privacy (Alex,
  2026-12-03). The request still needs their acceptance. The API's contact and name lookups
  (`GET /users/:actor/chat-contact`, the door's `/chat-door/contacts` and `/chat-door/names`) answer a member who
  blocked the asker as anyone: their request then stays pending, as below, so the block is never told.
- Message requests: `rc_room_creation` lets one person send 5 at once, then one every 30 minutes, since each can
  carry an intro (a request is a `/createRoom`, whose invites skip `rc_invites`; that still limits a re-invite through
  `/invite`); an account younger than 7 days sends at most 10 in any 24 hours, and one person has at most 20 pending
  requests from distinct people in any 24 hours, not counting people they blocked (the module).
- Every Megolm event is unpadded base64 whose `session_id` and `sender_key` are each exactly one 32-byte key and
  whose `device_id`, if any, is the sending device's own, so no clear field carries text. An intro is one, and is served only when it is the inviter's first encrypted event after the current invite.
  shortcut: "exactly one" intro rests on Synapse's per-room event creation lock, which is per process; enforce it in
  the database before adding event-creator workers.
- Friends skip the request (Alex, 2026-12-07): they already accepted each other. When the chat page looks a member
  up (`/chat-door/contacts`) and each holds the other as an accepted friend, the API signs a `friend` ticket (role
  `api`, exactly `localpart`, `cmd` and `friend`) to `POST /_synapse/client/unset/friend`, and the module lets that
  member's next invite to them in 10 minutes join them at once (`on_new_event`, as Synapse's `auto_accept_invites`),
  unless the invitee ignores the inviter. Everyone else's request keeps the rules above.
- No request from someone the invitee blocked reaches them: Synapse keeps an invite from anyone on the invitee's
  `m.ignored_user_list` out of their sync and push. It is taken as Synapse alone takes it, intro included (the module
  never serves that intro), so the sender cannot tell a block from a request nobody answered. A blocker's request to
  the person they blocked is refused.
- A block stops messages both ways: in a conversation both joined, no message or reaction goes while either has the
  other on `m.ignored_user_list` (the module reads Synapse's `ignored_users` table). The blocker's page shows "You
  blocked <name>" instead of the composer.

## Media

Photos and files in a conversation (`apps/chat` `matrix/attachments.ts`). The page strips a picture's metadata
(`packages/picture-metadata`), encrypts the file with a fresh AES-256-CTR key (matrix-sdk-crypto-wasm's
`Attachment.encrypt`), uploads the ciphertext with no file name, and sends an encrypted `m.image` or `m.file` whose
`file` block (`url`, `key`, `iv`, `hashes`) is inside the Megolm ciphertext. The policy sees only `m.room.encrypted`,
so nothing changes there: a file goes once both people have joined, as text does (`test/policy.test.ts`), and a
plaintext `m.image` with a `url` is refused like any plaintext message. The page shows no attachment in an intro.

- Authenticated media only (`enable_authenticated_media`): a download needs a chat token, and the legacy
  `/_matrix/media/*/download` serves nothing uploaded since. At most 25 MiB a file (`max_upload_size`, which Synapse
  enforces itself; the edge holds no body) and, per member, 100 MiB in ten minutes and 1 GiB a day
  (`media_upload_limits`, which count bytes, not files); no thumbnails, no URL previews, no remote media (federation is
  off). The edge lets one client address hold two uploads open (`inFlightReq`) and passes an upload on only once its
  token passes `whoami` (`forwardAuth`, without the body), so no anonymous body reaches Synapse's `/tmp`, where Twisted
  spools it; that `/tmp` is a 256 MiB tmpfs.
- The page refuses, by its first bytes, any container that can carry a location ("This file type can carry your
  location. Convert it to JPEG or PNG first."): every ISO-BMFF or QuickTime file (HEIF, MP4, MOV, JPEG 2000), TIFF and
  camera RAWs, GIF, JPEG XL, Matroska/WebM and AVI. `packages/picture-metadata` strips JPEG, PNG, WebP and AVIF only. A
  received picture shows inline only when its bytes are the type its message claims.
- Every file is stored in RustFS's `synapse-media` bucket by synapse-s3-storage-provider 1.7.0 before the upload
  answers (`store_synchronous`). Synapse's key is its own: a RustFS service account that `media-account.sh` makes
  with the root key before Synapse starts, and gives its policy again on every start, whose policy
  (`media-policy.json`) reads, writes and lists that bucket and nothing else. Synapse reads it from boto3's shared
  credentials file. RustFS is reached on network `synapse-media`, which holds only the two.
- The provider uploads from Synapse's local media folder, so that folder is a 1 GiB tmpfs that the module's
  `MediaCache` empties of files older than a minute; a download of an evicted file streams from the bucket.
- The server holds only ciphertext, and each key reaches only what its policy names: Synapse's cannot delete, reach
  another bucket or the admin API (`apps/chat/test/attachments.test.ts`).
- Deleted for real: a file goes from Synapse's records, its local folder and the bucket when the member deletes its
  message, at "Delete my message history" (every file they sent) and when their account is erased (after the
  deactivation, so no upload slips in; the account stays locked, not deleted, until every file is gone). Synapse's
  key cannot delete, so the API does it with its own `synapse-media-deleter` key (`media-deleter-policy.json`:
  `s3:DeleteObject` under `local_content/` and nothing else), made by `media-account.sh` beside Synapse's. The module's
  `POST /_synapse/client/unset/media/delete` (`media_delete.py`) takes the API's erase key in its own ticket form
  (`cmd` `list_media` or `delete_media`, `media` `*` or up to 100 ids): it lists a member's own uploads with their
  object keys, and deletes their rows and local files; one of another member's ids refuses the whole ticket. The API
  lists, deletes the objects (a key already gone counts), then deletes the rows, so a failure at any step leaves the
  rows and the next try finishes; a single file comes from the page through the door (`/media/delete`, then the
  API's `/chat-door/media/delete`, the member's live unset.sh session required), and the page deletes the file before
  the message, so a failure keeps the message for a retry. A history deletion that cannot delete them answers 503.
- shortcut: our own media deletion until Synapse implements MSC3911 (linking media to events, https://github.com/matrix-org/matrix-spec-proposals/pull/3911); switch to it then.
- Not bounded: an upload that never became a message (a send that failed and was never retried) stays until its
  member's history deletion or erasure. Synapse cannot tell which uploads a message names, since the event is
  end-to-end encrypted. Total storage is bounded only by the per-member limits times the number of members; give
  production a dedicated RustFS for chat with a bucket quota.

### Blocks

A block is one record across unset: `sh.unset.graph.block` in the member's private space (apps/api domains/graph).
Its chat side is the blocker's `m.ignored_user_list`. That account data is seen only by its owner and the server,
never room state, so the blocked person cannot read it. Only the API writes it (the edge refuses the page's write, so
a chat token cannot undo a block), signing in as the blocker with its server ticket (adapters/chat-server `ignore`):
at every block and unblock, from a profile or from chat, as the block's last step, and again at each of the blocker's
chat tickets, which adds every member they blocked. A chat outage therefore leaves a block whole in unset and
missing only in chat until the blocker next opens chat; the same covers a member blocked before either had chat.
From a conversation, the chat page asks the door for the block, then leaves the room, and lists no request from anyone
ignored. Chosen over the API pushing a block list into a module table or the module asking the API at each invite: no
new key, endpoint or table, and Synapse itself already drops an ignored user's invites and events from sync; the
module reads the table Synapse keeps of it.

No MSC3814 offline device: `experimental_features` is absent.

## Addresses

| What                            | Address                    | Network |
| ------------------------------- | -------------------------- | ------- |
| Synapse client API (door, API)  | `http://synapse:8008`      | `chat`  |
| Synapse's push to the chat door | `http://10.250.38.19:8090` | `chat`  |

The chat door must take `ipv4_address: 10.250.38.19` on `chat`: Synapse's pusher whitelist (`ip_range_whitelist`)
takes addresses, not names. The network's `ip_range` (10.250.38.24/29) keeps dynamic addresses off the fixed lower
half, so no container takes it first. The whitelist cannot limit the port, so the door answers notify on its count port only.
The edge lets through to Synapse only the client-server calls the chat page makes, each a method and an anchored
path pattern in [`client-allowlist.json`](client-allowlist.json), and refuses everything else: it falls through to
the chat door, which answers 404. A chat token reaches no other part of Synapse's client API. Refused among the rest:

- `/login` and every `/_synapse/*` path but the module's `GET /_synapse/client/unset/intro`, admin and the media
  deletion included: only
  the chat door and the API sign in, from network `chat`, and the chat page never logs in, so a public `/login` would
  only let anyone fill a member's login buckets;
- every `DELETE` under `room_keys`, and `PUT` of a backup version: Synapse lets any of a member's tokens delete a key
  backup version, and an old version is the only copy of the history an old recovery key locked. Only the API deletes
  one ("Delete my message history", on a fresh unset.sh passkey); the chat page keeps old versions, and the door
  archives their vaults;
- deactivation, `delete_devices` and device changes, password and 3PID changes, the user and room directories,
  `publicRooms`, every media call but the upload (`POST /_matrix/media/v3/upload`, the only upload path Synapse
  1.165.0 has, two open per client address at the edge) and the authenticated download, `logout`, state events, a plain `m.room.message`, invites outside `createRoom`, and account
  data other than the vault's and `m.direct`, any write of `m.ignored_user_list` (only the API keeps it), and any write of `sh.unset.chat.archived_vaults` (the page only reads it).

The chat door and the API reach Synapse inside network `chat`, so the edge does not limit them.

Each entry says where it comes from: `e2e` when the chat end-to-end tests saw the page make it, else the page code
that makes it. `bun deploy/services/synapse/client-routes.ts` writes each environment's Traefik routers from the
list (`deploy/environments/local/traefik/chat-matrix.yaml`, `deploy/environments/chatbrowser/traefik/matrix.yaml`);
never edit those by hand. Two tests keep the list honest:

- `apps/chat-server-policy/test/edge.test.ts` fails when a generated file is stale, when any other Traefik file routes
  to Synapse, when an allowlisted call does not reach Synapse or a dangerous one does, routing each request through
  the environment's rules as Traefik does, and for a Synapse port published beyond loopback;
- the chat end-to-end tests (`apps/chat/test`, `matrix-calls.ts`) fail when the page makes a call the list lacks. To
  rebuild the list from evidence, run them with `MATRIX_CALLS_OUT=<file>`, which records every call.

Sign-in limits (`rc_login` in `homeserver.yaml`): per account 30 at once, then one every 10 seconds, which a dozen box
loads and a lock's two sweeps fit; failed attempts set never to fill, since every login type is a signed single-use
ticket and the failed-attempt bucket is the member's own. The tests run at these values, except the per-address
bucket, since every test signs in from one address.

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

The `chat` profile also runs RustFS, its data in memory, on 127.0.0.1:9100; the attachment test reads it:
`RUSTFS_URL=http://127.0.0.1:9100`.

Two members chatting end to end (the chat page's `matrix/` adapter on the real Rust crypto, signed in as the door
signs them in) and a session that expires and comes back on the same device run against the same two:
`SYNAPSE_URL=… SYNAPSE_EXPIRY_URL=… bun test apps/chat/test`. Neither suite is part of `bun run check`.

## Not checked

- Trivy has not scanned the image: it is not installed on the machine that built it (2026-12-02). No waiver exists.
- The local environment was validated with `docker compose config` only, not started.
- `deploy/environments/local/chat-up.sh` runs Synapse without RustFS or the media tmpfs: an upload there fails.
