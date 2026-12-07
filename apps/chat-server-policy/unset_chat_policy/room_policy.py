"""The room policy: every room is an end-to-end encrypted direct message between two people.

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
  the other. Read from Synapse's `ignored_users` table, which it writes with the account data.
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
"""

import binascii
import json
import re
import time
from collections.abc import Mapping, Sequence
from typing import Any, Literal, Protocol

from synapse.module_api import (
    NOT_SPAM,
    DirectServeJsonResource,
    EventBase,
    JsonDict,
    ModuleApi,
    Requester,
    SynapseRequest,
)
from synapse.module_api.errors import Codes, SynapseError

from unset_chat_policy.ticket_login import plain, take_grant

MEGOLM = "m.megolm.v1.aes-sha2"
MEGOLM_REQUIRED = frozenset({"algorithm", "ciphertext", "session_id"})
MEGOLM_OPTIONAL = frozenset({"sender_key", "device_id"})
BASE64 = re.compile(r"[A-Za-z0-9+/]+")
# A Curve25519 or Ed25519 key: 32 bytes, so 43 characters of unpadded base64.
KEY_BYTES = 32
KEY_FIELDS = ("session_id", "sender_key")
CREATE_ROOM_KEYS = frozenset({"preset", "is_direct", "invite"})
MEMBER = "m.room.member"
# displayname and avatar_url are the global profile: with allow_per_room_profiles off Synapse drops a client's own and
# adds the profile's (synapse/handlers/room_member.py:806-812, 850-865). is_direct comes from /createRoom (room.py:1345).
MEMBER_KEYS = frozenset({"membership", "is_direct", "displayname", "avatar_url"})
DIRECT = "m.direct"
ENCRYPTION = "m.room.encryption"
ENCRYPTED = "m.room.encrypted"
REACTION = "m.reaction"
REDACTION = "m.room.redaction"
ROOM_SIZE = 2
REDACTABLE = frozenset({ENCRYPTED, REACTION})
INTRO_PATH = "/_synapse/client/unset/intro"
# Base64 Megolm of 500 UTF-16 units at 3 UTF-8 bytes each, plus the event's JSON, padding, MAC and signature.
INTRO_CIPHERTEXT = 2400
# element-web v1.12.35 packages/shared-components/src/core/EmojiPicker/QuickReactions.tsx:22, as code points.
QUICK_REACTIONS = frozenset(
    {
        "\U0001f44d",  # thumbs up
        "\U0001f44e",  # thumbs down
        "\U0001f604",  # smiling face with open mouth and smiling eyes
        "\U0001f389",  # party popper
        "\U0001f615",  # confused face
        "❤️",  # red heart, emoji presentation
        "\U0001f680",  # rocket
        "\U0001f440",  # eyes
    }
)
# The only module API that reads an event that is not state (module_api run_db_interaction).
EVENT_ROW = (
    "SELECT type, sender FROM events WHERE event_id = ? AND room_id = ?"
    " AND state_key IS NULL AND rejection_reason IS NULL"
)
ANY_ENCRYPTED = "SELECT 1 FROM events WHERE room_id = ? AND type = 'm.room.encrypted' LIMIT 1"
INTRO_ROW = (
    "SELECT e.event_id, j.json, EXISTS (SELECT 1 FROM redactions r WHERE r.redacts = e.event_id)"
    " FROM events e JOIN event_json j ON j.event_id = e.event_id"
    " WHERE e.room_id = ? AND e.sender = ? AND e.type = 'm.room.encrypted' AND e.rejection_reason IS NULL"
    " AND e.stream_ordering > (SELECT i.stream_ordering FROM current_state_events c"
    " JOIN events i ON i.event_id = c.event_id"
    " WHERE c.room_id = ? AND c.type = 'm.room.member' AND c.state_key = ?)"
    " ORDER BY e.stream_ordering LIMIT 1"
)
IGNORES = "SELECT 1 FROM ignored_users WHERE ignorer_user_id = ? AND ignored_user_id = ?"
PENDING_PER_DAY = 20
# Invites to a person in the last day that are still their current membership, from others than this inviter and
# than those they ignore.
PENDING_FROM_OTHERS = (
    "SELECT COUNT(DISTINCT m.sender) FROM events e JOIN room_memberships m ON m.event_id = e.event_id"
    " JOIN current_state_events c ON c.event_id = e.event_id"
    " WHERE e.type = 'm.room.member' AND e.received_ts > ? AND m.user_id = ? AND m.membership = 'invite'"
    " AND m.sender <> ? AND NOT EXISTS (SELECT 1 FROM ignored_users i"
    " WHERE i.ignorer_user_id = m.user_id AND i.ignored_user_id = m.sender)"
)
DAY_SECONDS = 24 * 60 * 60
YOUNG_ACCOUNT_SECONDS = 7 * DAY_SECONDS
YOUNG_INVITES_PER_DAY = 10
# events.received_ts is milliseconds and indexed for m.room.member (received_ts_idx), so this reads one day's members.
INVITES_SENT = (
    "SELECT COUNT(*) FROM events e JOIN room_memberships m ON m.event_id = e.event_id"
    " WHERE e.type = 'm.room.member' AND e.received_ts > ? AND m.sender = ? AND m.membership = 'invite'"
)

Verdict = Literal["NOT_SPAM"] | Codes


class Cursor(Protocol):
    def execute(self, sql: str, parameters: tuple[str, ...]) -> None: ...

    def fetchall(self) -> list[tuple[Any, ...]]: ...

    def fetchone(self) -> tuple[Any, ...] | None: ...


def is_key(value: str) -> bool:
    """Exactly one 32-byte key in canonical unpadded base64, so the field holds no other bytes."""
    if not BASE64.fullmatch(value):
        return False
    try:
        raw = binascii.a2b_base64(value + "=" * (-len(value) % 4), strict_mode=True)
    except binascii.Error:
        return False
    return len(raw) == KEY_BYTES and binascii.b2a_base64(raw, newline=False).decode().rstrip("=") == value


def is_megolm_content(content: Mapping[str, Any], device_id: str | None) -> bool:
    """Exactly Megolm's keys as non-empty strings, a reply's pointer aside, from the sending device `device_id`."""
    keys = frozenset(content) - {"m.relates_to"}
    if not MEGOLM_REQUIRED <= keys <= MEGOLM_REQUIRED | MEGOLM_OPTIONAL:
        return False
    if not all(isinstance(content[key], str) and content[key] != "" for key in keys):
        return False
    if not BASE64.fullmatch(content["ciphertext"]):
        return False
    if not all(is_key(content[key]) for key in KEY_FIELDS if key in keys):
        return False
    if "device_id" in keys and content["device_id"] != device_id:
        return False
    return bool(content["algorithm"] == MEGOLM)


def sending_device(event: EventBase) -> str | None:
    """The device that sent a local client's event: Synapse sets it when it builds one (handlers/message.py:739)."""
    device_id = getattr(event.internal_metadata, "device_id", None)
    return device_id if isinstance(device_id, str) and device_id != "" else None


def reply_target(content: Mapping[str, Any]) -> str | None:
    """The event a reply or a reference points at, or None for any other relation."""
    relates_to = content.get("m.relates_to")
    if isinstance(relates_to, dict) and frozenset(relates_to) == {"rel_type", "event_id"}:
        if relates_to["rel_type"] != "m.reference":
            return None
        event_id = relates_to["event_id"]
        return event_id if isinstance(event_id, str) and event_id != "" else None
    if not isinstance(relates_to, dict) or frozenset(relates_to) != {"m.in_reply_to"}:
        return None
    in_reply_to = relates_to["m.in_reply_to"]
    if not isinstance(in_reply_to, dict) or frozenset(in_reply_to) != {"event_id"}:
        return None
    event_id = in_reply_to["event_id"]
    return event_id if isinstance(event_id, str) and event_id != "" else None


def reaction_target(content: Mapping[str, Any]) -> str | None:
    relates_to = content.get("m.relates_to")
    if frozenset(content) != {"m.relates_to"} or not isinstance(relates_to, dict):
        return None
    if frozenset(relates_to) != {"rel_type", "event_id", "key"}:
        return None
    if relates_to["rel_type"] != "m.annotation" or relates_to["key"] not in QUICK_REACTIONS:
        return None
    event_id = relates_to["event_id"]
    return event_id if isinstance(event_id, str) and event_id != "" else None


def select_event(txn: Cursor, event_id: str, room_id: str) -> Sequence[tuple[str, str]]:
    txn.execute(EVENT_ROW, (event_id, room_id))
    return list(txn.fetchall())


def has_encrypted(txn: Cursor, room_id: str) -> bool:
    txn.execute(ANY_ENCRYPTED, (room_id,))
    return txn.fetchone() is not None


def select_intro(txn: Cursor, room_id: str, sender: str, invitee: str) -> tuple[str, str] | None:
    txn.execute(INTRO_ROW, (room_id, sender, room_id, invitee))
    row = txn.fetchone()
    return (str(row[0]), str(row[1])) if row is not None and not row[2] else None


def count_pending(txn: Cursor, since_ms: int, invitee: str, inviter: str) -> int:
    txn.execute(PENDING_FROM_OTHERS, (since_ms, invitee, inviter))
    row = txn.fetchone()
    return int(row[0]) if row is not None else 0


def ignores(txn: Cursor, ignorer: str, ignored: str) -> bool:
    txn.execute(IGNORES, (ignorer, ignored))
    return txn.fetchone() is not None


def count_invites(txn: Cursor, since_ms: int, sender: str) -> int:
    txn.execute(INVITES_SENT, (since_ms, sender))
    row = txn.fetchone()
    return int(row[0]) if row is not None else 0


def refuse(reason: str) -> SynapseError:
    return SynapseError(403, reason, Codes.FORBIDDEN)


class RoomPolicy:
    """Loaded from homeserver.yaml `modules:` as unset_chat_policy.RoomPolicy."""

    def __init__(self, config: dict[str, Any], api: ModuleApi) -> None:
        if config:
            raise ValueError("unset_chat_policy.RoomPolicy takes no config")
        self.api = api
        api.register_third_party_rules_callbacks(
            check_event_allowed=self.check_event_allowed,
            on_create_room=self.on_create_room,
            on_new_event=self.on_new_event,
        )
        api.register_spam_checker_callbacks(
            check_event_for_spam=self.check_event_for_spam,
            user_may_create_room=self.user_may_create_room,
            user_may_invite=self.user_may_invite,
            user_may_join_room=self.user_may_join_room,
        )
        api.register_web_resource(INTRO_PATH, Intro(self))

    async def on_create_room(
        self, requester: Requester, request_content: dict[str, Any], is_requester_admin: bool
    ) -> None:
        if frozenset(request_content) != CREATE_ROOM_KEYS:
            raise refuse("a room is created with exactly preset, is_direct and invite")
        if request_content["preset"] != "trusted_private_chat" or request_content["is_direct"] is not True:
            raise refuse("a room is a trusted_private_chat direct message")
        invite = request_content["invite"]
        if not isinstance(invite, list) or len(invite) != 1 or not isinstance(invite[0], str):
            raise refuse("a room starts with exactly one invitee")

    async def check_event_allowed(
        self, event: EventBase, state_events: Mapping[tuple[str, str], EventBase]
    ) -> tuple[bool, None]:
        if event.type != MEMBER:
            return True, None
        content = event.content
        return frozenset(content) <= MEMBER_KEYS and content.get("is_direct", True) is True, None

    async def on_new_event(self, event: EventBase, *args: Any) -> None:
        if event.type != MEMBER or not event.is_state() or event.content.get("membership") != "invite":
            return
        inviter, invitee = event.sender, event.state_key
        now = int(time.time())
        if not await self.api.run_db_interaction("unset_chat_friend_take", take_grant, inviter, invitee, now):
            return
        if await self.ignoring(invitee, inviter):
            return
        # In the background, as auto_accept_invites does: this callback runs inside the notifier.
        self.api.run_as_background_process(
            "unset_chat_friend_join", self.join_friend, invitee, inviter, event.room_id
        )

    async def join_friend(self, invitee: str, inviter: str, room_id: str) -> None:
        await self.api.update_room_membership(invitee, invitee, room_id, "join")
        data = self.api.account_data_manager
        # shortcut: read-modify-write with no compare-and-swap, so the invitee's page writing m.direct at the same
        # moment (apps/chat recordDirect) can drop one room; serialise per user if that shows.
        direct = plain(await data.get_global(invitee, DIRECT) or {})
        rooms = direct.get(inviter) if isinstance(direct.get(inviter), list) else []
        if room_id not in rooms:
            await data.put_global(invitee, DIRECT, {**direct, inviter: [*rooms, room_id]})

    async def user_may_create_room(self, user_id: str, room_config: JsonDict) -> Verdict:
        return NOT_SPAM if frozenset(room_config) <= CREATE_ROOM_KEYS else Codes.FORBIDDEN

    async def user_may_invite(self, inviter: str, invitee: str, room_id: str) -> Verdict:
        if await self.within_two(room_id, invitee) != NOT_SPAM:
            return Codes.FORBIDDEN
        if await self.ignoring(inviter, invitee):
            return Codes.FORBIDDEN
        since_ms = self.api.get_current_time_msec() - DAY_SECONDS * 1000
        pending = await self.api.run_db_interaction(
            "unset_chat_policy_pending", count_pending, since_ms, invitee, inviter
        )
        if pending >= PENDING_PER_DAY:
            return Codes.FORBIDDEN
        return await self.young_quota(inviter)

    async def young_quota(self, inviter: str) -> Verdict:
        """A young account's invites in the last day, this one excluded, stay under YOUNG_INVITES_PER_DAY."""
        info = await self.api.get_userinfo_by_id(inviter)
        if info is None:
            return Codes.FORBIDDEN
        now_ms = self.api.get_current_time_msec()
        if now_ms - info.creation_ts * 1000 >= YOUNG_ACCOUNT_SECONDS * 1000:
            return NOT_SPAM
        since_ms = now_ms - DAY_SECONDS * 1000
        sent = await self.api.run_db_interaction("unset_chat_policy_invites", count_invites, since_ms, inviter)
        return NOT_SPAM if sent < YOUNG_INVITES_PER_DAY else Codes.FORBIDDEN

    async def user_may_join_room(self, user: str, room: str, is_invited: bool) -> Verdict:
        return await self.within_two(room, user)

    async def within_two(self, room_id: str, user: str) -> Verdict:
        state = await self.api.get_room_state(room_id, [(MEMBER, None)])
        people = {state_key for (kind, state_key) in state if kind == MEMBER} | {user}
        return NOT_SPAM if len(people) <= ROOM_SIZE else Codes.FORBIDDEN

    async def check_event_for_spam(self, event: EventBase) -> Verdict:
        if event.is_state():
            return Codes.FORBIDDEN
        if event.type == REDACTION:
            return await self.check_redaction(event)
        state = await self.api.get_room_state(event.room_id, [(ENCRYPTION, ""), (MEMBER, None)])
        encryption = state.get((ENCRYPTION, ""))
        if encryption is None or encryption.content.get("algorithm") != MEGOLM:
            return Codes.FORBIDDEN
        members = {key: member.membership for (kind, key), member in state.items() if kind == MEMBER}
        if sorted(members.values()) == ["invite", "join"] and members.get(event.sender) == "join":
            invitee = next(key for key, membership in members.items() if membership == "invite")
            return await self.check_intro(event, invitee)
        if list(members.values()).count("join") != ROOM_SIZE:
            return Codes.FORBIDDEN
        other = next(key for key in members if key != event.sender)
        if await self.ignoring(event.sender, other) or await self.ignoring(other, event.sender):
            return Codes.FORBIDDEN
        if event.type == REACTION:
            return await self.message_here(reaction_target(event.content), event.room_id)
        if event.type == ENCRYPTED and is_megolm_content(event.content, sending_device(event)):
            if "m.relates_to" not in event.content:
                return NOT_SPAM
            return await self.message_here(reply_target(event.content), event.room_id)
        return Codes.FORBIDDEN

    async def check_intro(self, event: EventBase, invitee: str) -> Verdict:
        """The inviter's one intro to a pending request: bare Megolm, its ciphertext at most INTRO_CIPHERTEXT long."""
        content = event.content
        if event.type != ENCRYPTED or not is_megolm_content(content, sending_device(event)):
            return Codes.FORBIDDEN
        if "m.relates_to" in content:
            return Codes.FORBIDDEN
        if len(content["ciphertext"]) > INTRO_CIPHERTEXT or await self.ignoring(event.sender, invitee):
            return Codes.FORBIDDEN
        sent = await self.api.run_db_interaction("unset_chat_policy_intro", has_encrypted, event.room_id)
        return Codes.FORBIDDEN if sent else NOT_SPAM

    async def intro_for(self, user_id: str, room_id: str) -> JsonDict | None:
        """The intro of the request `user_id` is invited to in `room_id`, as a client event; None for anyone else."""
        state = await self.api.get_room_state(room_id, [(MEMBER, None)])
        members = {key: member.membership for (kind, key), member in state.items() if kind == MEMBER}
        inviters = [key for key, membership in members.items() if membership == "join"]
        if members.get(user_id) != "invite" or len(members) != ROOM_SIZE or len(inviters) != 1:
            return None
        if await self.ignoring(user_id, inviters[0]):
            return None
        found = await self.api.run_db_interaction(
            "unset_chat_policy_intro", select_intro, room_id, inviters[0], user_id
        )
        if found is None:
            return None
        pdu = json.loads(found[1])
        keys = ("room_id", "sender", "type", "content", "origin_server_ts")
        return {"event_id": found[0], **{key: pdu[key] for key in keys}}

    async def check_redaction(self, event: EventBase) -> Verdict:
        """Only the sender's own encrypted message or reaction here, with no reason."""
        if not frozenset(event.content) <= {"redacts"} or not isinstance(event.redacts, str):
            return Codes.FORBIDDEN
        found = await self.event_here(event.redacts, event.room_id)
        if found is None or found[1] != event.sender:
            return Codes.FORBIDDEN
        return NOT_SPAM if found[0] in REDACTABLE else Codes.FORBIDDEN

    async def ignoring(self, ignorer: str, ignored: str) -> bool:
        return bool(await self.api.run_db_interaction("unset_chat_policy_ignores", ignores, ignorer, ignored))

    async def message_here(self, event_id: str | None, room_id: str) -> Verdict:
        found = None if event_id is None else await self.event_here(event_id, room_id)
        return NOT_SPAM if found is not None and found[0] == ENCRYPTED else Codes.FORBIDDEN

    async def event_here(self, event_id: str, room_id: str) -> tuple[str, str] | None:
        rows = await self.api.run_db_interaction("unset_chat_policy_event", select_event, event_id, room_id)
        return rows[0] if len(rows) == 1 else None


class Intro(DirectServeJsonResource):
    """`GET ?room_id=`: the intro of the request the caller is invited to there (RoomPolicy.intro_for), else 404."""

    def __init__(self, policy: RoomPolicy) -> None:
        super().__init__()
        self.policy = policy

    async def _async_render_GET(self, request: SynapseRequest) -> tuple[int, JsonDict]:
        requester = await self.policy.api.get_user_by_req(request)
        room_id = request.args.get(b"room_id", [b""])[0].decode("utf-8", "replace")
        intro = await self.policy.intro_for(requester.user.to_string(), room_id) if room_id else None
        if intro is None:
            return 404, {"errcode": "M_NOT_FOUND", "error": "No intro"}
        return 200, intro
