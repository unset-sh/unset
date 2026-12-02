"""Sign-in to unset.cc chat by the API's Ed25519 tickets: no MAS, no admin credential, no other way in.

Two login types, which are also the only user-interactive auth stages a chat user is offered, registered with
`register_password_auth_provider_callbacks(auth_checkers=...)` (docs/modules/password_auth_provider_callbacks.md at
element-hq/synapse v1.165.0):

- `org.unset.door {identifier, envelope}`: a browser's sign-in, from the chat door. `envelope` is the door's (kid
  `door`, aud `chat-server`, exactly `ticket` beside aud, exp and jti), carrying the API's sign-in ticket as the
  browser gave it (kid `api`, aud `chat-door`, exactly did, localpart, sessionRef and state). The door co-signs only
  after it matched the ticket's state with the browser's cookie, so a ticket carried off to another browser cannot
  be redeemed here directly.
- `org.unset.ticket {identifier, ticket}`: the API's own server ticket (kid `api`, aud `chat-server`, exactly
  `localpart`), with which the API ends devices and deletes accounts through the client API (`/logout`,
  `/delete_devices`, `/account/deactivate`), and which satisfies their user-interactive auth.

Both are JWS compact tokens as packages/chat-envelope signs them: protected header exactly {alg: Ed25519, kid}, a flat
payload, exp at most 65 s ahead. The identifier must name the ticket's localpart. The ticket's jti is burnt in the
module's own table, unset_chat_ticket_jti (created if missing, through run_db_interaction), before the login is
allowed, so each ticket signs in once, across restarts and workers. A ticket for a user who does not exist yet
registers them: an account is made by its first sign-in. Synapse refuses a deactivated user after this check
(synapse/rest/client/login.py:426-430). The device id is the client's: Synapse takes login_submission["device_id"]
(login.py:435) and keeps an existing device and its keys (handlers/device.py check_device_registered).

PyNaCl verifies the signatures: Synapse itself pins it (requirements.txt), and the standard library has no Ed25519.
"""

import base64
import json
import re
import time
from collections.abc import Awaitable, Callable, Mapping
from typing import Any, Protocol

from nacl.exceptions import BadSignatureError
from nacl.signing import VerifyKey
from synapse.module_api import ModuleApi
from synapse.module_api.errors import SynapseError

DOOR_LOGIN = "org.unset.door"
SERVER_LOGIN = "org.unset.ticket"
MAX_TOKEN = 4096
# packages/chat-envelope MAX_LIFETIME_SECONDS and its clock skew.
MAX_AHEAD_SECONDS = 65
JTI = re.compile(r"[A-Za-z0-9_-]{16,64}")
B64URL = re.compile(r"[A-Za-z0-9_-]+")
TOKEN = re.compile(r"[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+")
LOCALPART = re.compile(r"[a-z0-9]{24}")
DID = re.compile(r"did:(plc:[a-z2-7]{24}|web:[a-z0-9.-]{1,253})")
VALUE_43 = re.compile(r"[A-Za-z0-9_-]{43}")
# packages/chat-envelope GATES: what the API checked before signing; the door holds the rest of the gate.
GATE = re.compile(r"passkey|door")
# Each signed token's kid, aud and own fields (beside aud, exp and jti), each in its form.
DOOR_ENVELOPE = ("door", "chat-server", {"ticket": TOKEN})
SIGN_IN_TICKET = (
    "api",
    "chat-door",
    {"did": DID, "localpart": LOCALPART, "sessionRef": VALUE_43, "state": VALUE_43, "gate": GATE},
)
SERVER_TICKET = ("api", "chat-server", {"localpart": LOCALPART})
Form = tuple[str, str, Mapping[str, re.Pattern[str]]]

JTI_TABLE = "CREATE TABLE IF NOT EXISTS unset_chat_ticket_jti (jti TEXT PRIMARY KEY, expires_at BIGINT NOT NULL)"
JTI_FORGET = "DELETE FROM unset_chat_ticket_jti WHERE expires_at < ?"
JTI_BURN = "INSERT INTO unset_chat_ticket_jti (jti, expires_at) VALUES (?, ?) ON CONFLICT (jti) DO NOTHING"

LoginResult = tuple[str, Callable[[Any], Awaitable[None]] | None] | None


class Cursor(Protocol):
    def execute(self, sql: str, parameters: tuple[Any, ...] = ()) -> None: ...

    @property
    def rowcount(self) -> int: ...


def b64url(part: str) -> bytes:
    if not B64URL.fullmatch(part):
        raise ValueError("not base64url")
    return base64.urlsafe_b64decode(part + "=" * (-len(part) % 4))


def read_token(keys: Mapping[str, VerifyKey], token: object, form: Form, now: int) -> dict[str, Any] | None:
    """The claims of a token signed by `form`'s kid, for its aud, exactly its fields, unexpired; else None."""
    kid, aud, fields = form
    if not isinstance(token, str) or len(token) > MAX_TOKEN:
        return None
    try:
        head, body, signature = token.split(".")
        header = json.loads(b64url(head))
        if header != {"alg": "Ed25519", "kid": kid}:
            return None
        # The signature before any claim is read.
        keys[kid].verify(f"{head}.{body}".encode("ascii"), b64url(signature))
        claims = json.loads(b64url(body))
    except (ValueError, BadSignatureError):
        return None
    if not isinstance(claims, dict) or frozenset(claims) != frozenset({"aud", "exp", "jti", *fields}):
        return None
    exp, jti = claims["exp"], claims["jti"]
    if claims["aud"] != aud or type(exp) is not int or not now <= exp <= now + MAX_AHEAD_SECONDS:
        return None
    if not isinstance(jti, str) or not JTI.fullmatch(jti):
        return None
    formed = all(isinstance(claims[key], str) and pattern.fullmatch(claims[key]) for key, pattern in fields.items())
    return claims if formed else None


def create_table(txn: Cursor) -> None:
    txn.execute(JTI_TABLE)


def burn(txn: Cursor, jti: str, exp: int, now: int) -> bool:
    """Records `jti` until `exp`; False when it was recorded before. A row past its exp can no longer match a token."""
    txn.execute(JTI_FORGET, (now - MAX_AHEAD_SECONDS,))
    txn.execute(JTI_BURN, (jti, exp))
    return txn.rowcount == 1


def public_key(path: str) -> VerifyKey:
    with open(path, encoding="ascii") as file:
        raw = file.read().strip()
    if not VALUE_43.fullmatch(raw):
        raise ValueError(f"{path}: a raw Ed25519 public key, base64url")
    return VerifyKey(b64url(raw))


class TicketLogin:
    """Loaded from homeserver.yaml `modules:` as unset_chat_policy.TicketLogin, with the two public keys' files."""

    def __init__(self, config: dict[str, Any], api: ModuleApi) -> None:
        if frozenset(config) != {"api_public_key_path", "door_public_key_path"}:
            raise ValueError("unset_chat_policy.TicketLogin takes api_public_key_path and door_public_key_path")
        self.api = api
        self.table_ready = False
        self.keys = {
            "api": public_key(config["api_public_key_path"]),
            "door": public_key(config["door_public_key_path"]),
        }
        api.register_password_auth_provider_callbacks(
            auth_checkers={
                (DOOR_LOGIN, ("envelope",)): self.check_door,
                (SERVER_LOGIN, ("ticket",)): self.check_server,
            }
        )

    async def check_door(self, username: str, login_type: str, login_dict: dict[str, Any]) -> LoginResult:
        now = int(time.time())
        envelope = read_token(self.keys, login_dict.get("envelope"), DOOR_ENVELOPE, now)
        ticket = None if envelope is None else read_token(self.keys, envelope["ticket"], SIGN_IN_TICKET, now)
        return None if ticket is None else await self.sign_in(username, ticket, now)

    async def check_server(self, username: str, login_type: str, login_dict: dict[str, Any]) -> LoginResult:
        now = int(time.time())
        ticket = read_token(self.keys, login_dict.get("ticket"), SERVER_TICKET, now)
        return None if ticket is None else await self.sign_in(username, ticket, now)

    async def sign_in(self, username: str, ticket: dict[str, Any], now: int) -> LoginResult:
        user_id = self.api.get_qualified_user_id(ticket["localpart"])
        if self.api.get_qualified_user_id(username) != user_id:
            return None
        await self.ensure_table()
        if not await self.api.run_db_interaction("unset_chat_ticket_burn", burn, ticket["jti"], ticket["exp"], now):
            return None
        if await self.api.check_user_exists(user_id) is None:
            try:
                await self.api.register_user(ticket["localpart"])
            except SynapseError:
                # Two first sign-ins at once: the other one registered the user.
                if await self.api.check_user_exists(user_id) is None:
                    raise
        return user_id, None

    async def ensure_table(self) -> None:
        if self.table_ready:
            return
        try:
            await self.api.run_db_interaction("unset_chat_ticket_table", create_table)
            self.table_ready = True
        except Exception:  # noqa: BLE001
            # Two first sign-ins create it at once and PostgreSQL refuses the second (pg_type's unique index); the
            # table then exists, and a burn without it fails, which refuses the sign-in.
            pass
