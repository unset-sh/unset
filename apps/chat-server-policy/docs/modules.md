# chat-server-policy modules

The Synapse modules in `unset_chat_policy/`, as their docstrings described them. The docstrings keep a short summary.

## Room policy (`room_policy.py`)

The room policy: every room is an end-to-end encrypted direct message between two people.

An allowlist, failing closed: an exception in a callback rejects the request too. Callbacks are Synapse 1.165.0's
(docs/modules/third_party_rules_callbacks.md and spam_checker_callbacks.md at element-hq/synapse v1.165.0).

- `on_create_room` sees every /createRoom body, a server admin's included. It takes only
  `{preset: trusted_private_chat, is_direct: true, invite: [one user]}`. Megolm m.room.encryption comes from
  homeserver.yaml (`encryption_enabled_by_default_for_room_type: all`), so no initial state is taken.
- `user_may_create_room` refuses room upgrades, whose synthesised body carries other keys.
- `user_may_invite` and `user_may_join_room` refuse a third person: anyone with no membership event in the room
  once two people have one. Leave and ban count, so a room one person left never takes a newcomer.
- An invite from someone the invitee ignores (`m.ignored_user_list`, which apps/api keeps in step with unset's blocks)
  is taken like any other, as Synapse takes it alone: Synapse keeps it out of the invitee's sync (handlers/sync.py)
  and push (visibility.py), so the inviter cannot tell a block from a request nobody answered. So is its intro, which
  the intro resource then never serves. An invite from a blocker to the person they ignore is refused.
- A block stops messages both ways: no message or reaction in a room whose two people are joined while either ignores
  the other. Read from Synapse's `ignored_users` table, which it writes with the account data. Unfriending keeps an
  existing conversation open by design (Alex, 2026-12-14); blocking is how a member stops it, along with new requests
  and a friend grant still pending (apps/chat/test/block-stops-chat.test.ts).
- `user_may_invite` also throttles message requests from new accounts: an account younger than YOUNG_ACCOUNT_SECONDS
  sends at most YOUNG_INVITES_PER_DAY invites in any 24 hours. homeserver.yaml's `rc_room_creation` limits everyone
  else, since a request is a /createRoom, whose invites skip `rc_invites` (handlers/room.py, ratelimit=False). For the
  person asked, which no Synapse setting reaches, it takes at most PENDING_PER_DAY requests from distinct people in
  any 24 hours that are still pending, not counting people they ignore, whose requests they never see.
- `check_event_allowed` sees every event built for a local client, membership included:
  _local_membership_update calls event_creation_handler.create_event (synapse/handlers/room_member.py:482), which runs
  this callback (synapse/handlers/message.py:1435), in the 1.165.0 image. It takes an m.room.member event only with
  keys from MEMBER_KEYS, so no `reason` or other text reaches an invitee before they accept.
- `check_event_for_spam` runs for every non-member event a local client sends (/send, /state but m.room.member,
  /redact), inside Synapse's per-room event creation lock, which also covers persisting it (handlers/message.py:1093,
  max_count 1), so a check that reads the room's events sees every earlier send. shortcut: that lock is per process,
  so "exactly one" intro holds only while one Synapse process creates events; enforce it in the database (a unique
  constraint) before adding event-creator workers. It refuses every state event after
  creation. While the invitee is only invited it takes one intro from the inviter: their first m.room.encrypted, bare
  Megolm with at most INTRO_CIPHERTEXT characters of ciphertext. Megolm here, intro or not, is unpadded base64 with
  key fields of exactly one 32-byte key each, and a device id, if any, that is the sending device's own. Every
  other message and reaction waits until both people have joined. Then it takes only:
  - m.room.encrypted with exactly Megolm's keys, optionally a reply `{m.in_reply_to: {event_id}}` to a message here,
    or a reference `{rel_type: m.reference, event_id}` to one: the in-room verification of a partner (spec v1.18
    "Key verification framework"), whose m.key.verification.* events relate to the request by reference and which
    the chat page sends Megolm-encrypted (apps/chat matrix/verification.ts), the relation staying in the clear;
  - m.reaction, exactly an annotation of a message here with one of the eight quick reactions, since a free key
    would be text in the clear;
  - a redaction, with no reason, of the sender's own encrypted message or reaction here.

- `on_new_event` skips the request between friends: an invite whose inviter the API vouched for as the invitee's
  friend in the last FRIEND_GRANT_SECONDS (ticket_login.py `friend`, asked when the inviter looked them up) joins
  the invitee at once, unless they ignore the inviter, and lists the room in their m.direct, as Synapse's own
  auto_accept_invites does (synapse/events/auto_accept_invites.py). Every rule above still holds: the invite was
  taken first, and the join is checked like any other.

`GET /_synapse/client/unset/intro?room_id=` (`register_web_resource`) gives an invitee that intro before they join,
which Synapse's client API does not: an invited member reads no room event (rest/client/room.py
check_user_in_room_or_world_readable, visibility.py under `shared`), and since MSC4319 their sync's own invite carries
no event id to anchor /context on. It answers only the room's invitee, with the joined inviter's intro as Synapse
stored it (ciphertext), or 404: only their first encrypted event after the current invite, so not one from before a
decline, and not a later one once the first is redacted. No module callback sees a to-device send (handlers/devicemessage.py), so an Olm intro
could be neither counted nor capped.

Not covered, by Synapse's design: a server admin skips the invite, join and create checks. No chat account is an admin.

## Ticket sign-in (`ticket_login.py`)

Sign-in to unset.cc chat by the API's Ed25519 tickets: no MAS, no admin credential, no other way in.

Four login types, which are also the only user-interactive auth (UIA) stages a chat user is offered, registered with
`register_password_auth_provider_callbacks(auth_checkers=...)` (docs/modules/password_auth_provider_callbacks.md at
element-hq/synapse v1.165.0):

- `org.unset.door {identifier, envelope, session}`: a browser's sign-in, from the chat door, and never a UIA stage.
  `envelope` is the door's (role `door`, aud `chat-server`, exactly `ticket` beside aud, exp and jti), carrying the
  API's sign-in ticket as the browser gave it (role `api`, aud `chat-door`, exactly did, localpart, sessionRef, state
  and gate). The door co-signs only after it matched the ticket's state with the browser's cookie, so a ticket carried
  off to another browser cannot be redeemed here directly. `session` must be exactly `login`: in UIA the auth dict's
  session is either empty (Synapse then makes a new one) or one Synapse made and found, 24 random letters
  (storage/databases/main/ui_auth.py create_ui_auth_session), so a door envelope passes no UIA at all, neither a
  cross-signing reset nor `/account/deactivate`.
- `org.unset.reset {identifier, envelope, session}`: "Start setup again" (apps/chat). The door's envelope around a
  ticket whose gate is `reset`, which passes only the UIA of `POST /keys/device_signing/upload`, and only while the
  member has no key backup (`e2e_room_keys_versions`) and no default secret storage key (an `account_data` row of
  `m.secret_storage.default_key`, whatever its content): an identity nothing was ever locked under.
- `org.unset.erase {identifier, ticket, session}`: the API's erase ticket (role `erase`, its own key, aud
  `chat-server`, exactly `localpart`), which passes only the UIA of `POST /account/deactivate`.
- `org.unset.force_reset {identifier, envelope, session}`: a member who lost both their recovery key and every chat
  passkey starts over. The door's envelope (as `org.unset.door`'s) around the API's ticket signed with the erase key
  (role `erase`, aud `chat-server`, exactly `localpart` and `cmd` `force_reset`): the API signs it only with an unset.sh
  step-up made for that hop and tells the member, and the door wraps it only in the redeem whose sign-in ticket names
  the same member, so neither key alone replaces an identity. It passes only the UIA of `POST
/keys/device_signing/upload`, and it skips the reset type's vault check: it replaces the cross-signing identity and
  nothing else. Neither it nor any other path here deletes a key backup or account data; the old backup versions stay
  readable.

The API's server ticket (role `api`, aud `chat-server`, exactly `localpart`) is not a login type, so it passes no UIA:
an auth checker is told only the user and its declared fields (handlers/auth.py:1332-1361), the same at /login and in
UIA, so it cannot tell a sign-in from a cross-signing reset. The ticket goes instead to `POST
/_synapse/client/unset/server-login` (`register_web_resource`, docs/modules/writing_a_module.md), which answers a
two-minute `m.login.token` (`create_login_token`); /login takes that type unconditionally (rest/client/login.py:247)
and it is no UIA stage (handlers/auth.py:398-425, 702-722). The API signs in with it to end a device (`/logout`) or
to make the user. The edge refuses `/_synapse/*` from the internet.

`POST /_synapse/client/unset/archive-vault {envelope}` (the door's, role `door`, exactly `localpart` and `cmd`
`archive_vault`) appends the member's current vault to `sh.unset.chat.archived_vaults`, read by the module itself
(`ModuleApi.account_data_manager`, and the current backup version read from `e2e_room_keys_versions`), unless an equal
entry is there. Nothing here removes one. Twisted's DeferredLock (Synapse's own reactor) keeps two appends from
losing one another.

The erase, reset and force_reset types are told which operation they authorise only through the UIA session they
name, and it must be one their ticket's user started signed in: Synapse writes that user, from the access token, as
`request_user_id` in the session's `serverdict` when it makes it (handlers/auth.py validate_user_via_ui_auth). So at
/login, which a checker cannot tell from UIA, they open nothing without a session that user's own token began. The
documented exceptions to ModuleApi alone are reads of Synapse's `ui_auth_sessions` (schema
main/delta/58/03persist_ui_auth.sql, unchanged to 1.165.0) and, for a reset (not a force_reset),
`e2e_room_keys_versions` (`deleted` 0 for a live version) and `account_data` (main/full_schemas), through
`run_db_interaction` in one transaction, never a cache. Every one of them is a read. A changed table makes the read
fail, which refuses.

All are JWS compact tokens as packages/chat-envelope signs them: protected header exactly {alg: Ed25519, kid}, a flat
payload, exp at most 65 s ahead. The identifier must name the ticket's localpart. The ticket's jti is burnt in the
module's own table, unset_chat_ticket_jti (created if missing, through run_db_interaction), before the login is
allowed, so each ticket signs in once, across restarts and workers. A door or server ticket for a user who does not
exist yet registers them: an account is made by its first sign-in. Synapse refuses a deactivated user after this
check (synapse/rest/client/login.py:426-430). The device id is the client's: Synapse takes login_submission["device_id"]
(login.py:435) and keeps an existing device and its keys (handlers/device.py check_device_registered).

PyNaCl verifies the signatures: Synapse itself pins it (requirements.txt), and the standard library has no Ed25519.

## Media deletion (`media_delete.py`)

Deletes a member's uploads, for the API: one sent file when its message is deleted, or all of them at "Delete my
message history" and at erasure.

`POST /_synapse/client/unset/media/delete {ticket}` (`register_web_resource`, docs/modules/writing_a_module.md). The
ticket is the API's, signed with its erase key (role `erase`, aud `chat-server`, exactly `localpart`, `cmd` and
`media`); it is a different form from the deactivation's erase ticket, so neither passes for the other. `media` is
`*` or up to BATCH media ids, space-separated.

- `cmd` `list_media` reads: `{media: [{media_id, key}]}`, the member's uploads named (an id no row has is left out),
  or with `*` the oldest BATCH of them. `key` is the object's key in the bucket: synapse-s3-storage-provider 1.7.0
  stores a file at its path under media_store_path (s3_storage_provider.py store_file, `prefix` empty), which is
  `local_content/<id[0:2]>/<id[2:4]>/<id[4:]>` (synapse/media/filepath.py local_media_filepath_rel).
- `cmd` `delete_media` deletes the rows of the ids named, in `local_media_repository` and
  `local_media_repository_thumbnails`, in one transaction, then the local files: `{deleted: [ids]}`. Never `*`.

An id that is another member's refuses the whole ticket (403). The API lists, deletes the objects with its own
delete-only key (Synapse's key cannot delete), then deletes the rows: a failure at any step leaves the rows, so the
next try lists the same files again. Synapse's own deletion (MediaRepository.delete_local_media_ids) is not on
ModuleApi, and it never touches the bucket (storage_provider.py has no delete), so the rows are deleted through
`run_db_interaction` (schema main/full_schemas/72, unchanged to 1.165.0; no cache holds them,
storage/databases/main/media_repository.py get_local_media). Ids come from `random_string(24)`, ASCII letters only
(media/media_repository.py create_or_update_content), and each is matched against that form before it names a path,
so no path leaves the media folder.

## Media cache eviction (`media_cache.py`)

Empties Synapse's local media folder of files the bucket already holds.

synapse-s3-storage-provider 1.7.0 uploads each file from media_store_path (s3_storage_provider.py store_file), so
Synapse keeps a local copy of every upload. With `store_synchronous: true` an upload answers only once the bucket has
the file, so any local file older than an upload's lifetime is a cache, and a download of a missing one streams from
the bucket (synapse/media/media_storage.py fetch_media). Every CHECK_MS this deletes files older than MAX_AGE_S, a
minute, so one member's uploads cannot hold the folder; compose.yaml caps its size. A file it cannot remove is logged
and skipped, never the end of the sweep. Uses ModuleApi.looping_background_call and defer_to_thread
(synapse/module_api/**init**.py, Synapse 1.165.0).
