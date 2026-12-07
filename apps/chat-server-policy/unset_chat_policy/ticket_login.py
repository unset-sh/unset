"""Sign-in to unset.cc chat by the API's Ed25519 tickets: no MAS, no admin credential, no other way in.

Four login types, which are also the only user-interactive auth (UIA) stages a chat user is offered, registered with
`register_password_auth_provider_callbacks(auth_checkers=...)` (docs/modules/password_auth_provider_callbacks.md at
element-hq/synapse v1.165.0):

- `org.unset.door {identifier, envelope, session}`: a browser's sign-in, from the chat door, and never a UIA stage.
  `envelope` is the door's (kid `door`, aud `chat-server`, exactly `ticket` beside aud, exp and jti), carrying the
  API's sign-in ticket as the browser gave it (kid `api`, aud `chat-door`, exactly did, localpart, sessionRef, state
  and gate). The door co-signs only after it matched the ticket's state with the browser's cookie, so a ticket carried
  off to another browser cannot be redeemed here directly. `session` must be exactly `login`: in UIA the auth dict's
  session is either empty (Synapse then makes a new one) or one Synapse made and found, 24 random letters
  (storage/databases/main/ui_auth.py create_ui_auth_session), so a door envelope passes no UIA at all, neither a
  cross-signing reset nor `/account/deactivate`.
- `org.unset.reset {identifier, envelope, session}`: "Start setup again" (apps/chat). The door's envelope around a
  ticket whose gate is `reset`, which passes only the UIA of `POST /keys/device_signing/upload`, and only while the
  member has no key backup (`e2e_room_keys_versions`) and no default secret storage key (an `account_data` row of
  `m.secret_storage.default_key`, whatever its content): an identity nothing was ever locked under.
- `org.unset.erase {identifier, ticket, session}`: the API's erase ticket (kid `erase`, its own key, aud
  `chat-server`, exactly `localpart`), which passes only the UIA of `POST /account/deactivate`.
- `org.unset.force_reset {identifier, envelope, session}`: a member who lost both their recovery key and every chat
  passkey starts over. The door's envelope (as `org.unset.door`'s) around the API's ticket signed with the erase key
  (kid `erase`, aud `chat-server`, exactly `localpart` and `cmd` `force_reset`): the API signs it only with an unset.sh
  step-up made for that hop and tells the member, and the door wraps it only in the redeem whose sign-in ticket names
  the same member, so neither key alone replaces an identity. It passes only the UIA of `POST
  /keys/device_signing/upload`, and it skips the reset type's vault check: it replaces the cross-signing identity and
  nothing else. Neither it nor any other path here deletes a key backup or account data; the old backup versions stay
  readable.

The API's server ticket (kid `api`, aud `chat-server`, exactly `localpart`) is not a login type, so it passes no UIA:
an auth checker is told only the user and its declared fields (handlers/auth.py:1332-1361), the same at /login and in
UIA, so it cannot tell a sign-in from a cross-signing reset. The ticket goes instead to `POST
/_synapse/client/unset/server-login` (`register_web_resource`, docs/modules/writing_a_module.md), which answers a
two-minute `m.login.token` (`create_login_token`); /login takes that type unconditionally (rest/client/login.py:247)
and it is no UIA stage (handlers/auth.py:398-425, 702-722). The API signs in with it to end a device (`/logout`) or
to make the user. The edge refuses `/_synapse/*` from the internet.

`POST /_synapse/client/unset/archive-vault {envelope}` (the door's, kid `door`, exactly `localpart` and `cmd`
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
"""

import base64
import json
import re
import time
from collections.abc import Awaitable, Callable, Mapping
from typing import Any, Protocol

from nacl.exceptions import BadSignatureError
from nacl.signing import VerifyKey
from synapse.module_api import DirectServeJsonResource, ModuleApi, SynapseRequest, parse_json_object_from_request
from synapse.module_api.errors import SynapseError
from twisted.internet.defer import DeferredLock

DOOR_LOGIN = "org.unset.door"
RESET_LOGIN = "org.unset.reset"
ERASE_LOGIN = "org.unset.erase"
FORCE_RESET_LOGIN = "org.unset.force_reset"
# The door's `session` at /login: never a UIA session id (see the module docstring).
DOOR_SESSION = "login"
SERVER_LOGIN_PATH = "/_synapse/client/unset/server-login"
ARCHIVE_PATH = "/_synapse/client/unset/archive-vault"
FRIEND_PATH = "/_synapse/client/unset/friend"
# How long the API's word that two members are friends lets the next invite between them skip the request.
FRIEND_GRANT_SECONDS = 600
# apps/chat matrix/recovery.ts ARCHIVE_TYPE and VAULT_SECRETS.
ARCHIVE_TYPE = "sh.unset.chat.archived_vaults"
VAULT_SECRETS = (
    "m.cross_signing.master",
    "m.cross_signing.self_signing",
    "m.cross_signing.user_signing",
    "m.megolm_backup.v1",
)
LOGIN_TOKEN_MS = 120_000
# The only request an erase ticket authorises (UIA keeps the session's uri and method fixed: handlers/auth.py:540-552).
DEACTIVATE = re.compile(r"/_matrix/client/(?:r0|v3)/account/deactivate")
# The only request a reset ticket authorises (rest/client/keys.py SigningKeyUploadServlet).
DEVICE_SIGNING_UPLOAD = re.compile(r"/_matrix/client/(?:r0|v3|unstable)/keys/device_signing/upload")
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
GATE = re.compile(r"passkey|door|reset")
# Each signed token's kid, aud and own fields (beside aud, exp and jti), each in its form.
DOOR_ENVELOPE = ("door", "chat-server", {"ticket": TOKEN})
SIGN_IN_TICKET = (
    "api",
    "chat-door",
    {"did": DID, "localpart": LOCALPART, "sessionRef": VALUE_43, "state": VALUE_43, "gate": GATE},
)
SERVER_TICKET = ("api", "chat-server", {"localpart": LOCALPART})
ERASE_TICKET = ("erase", "chat-server", {"localpart": LOCALPART})
FORCE_RESET_TICKET = (
    "erase",
    "chat-server",
    {"localpart": LOCALPART, "cmd": re.compile(r"force_reset")},
)
ARCHIVE_ENVELOPE = ("door", "chat-server", {"localpart": LOCALPART, "cmd": re.compile(r"archive_vault")})
FRIEND_TICKET = ("api", "chat-server", {"localpart": LOCALPART, "cmd": re.compile(r"friend"), "friend": LOCALPART})
Form = tuple[str, str, Mapping[str, re.Pattern[str]]]

JTI_TABLE = "CREATE TABLE IF NOT EXISTS unset_chat_ticket_jti (jti TEXT PRIMARY KEY, expires_at BIGINT NOT NULL)"
JTI_FORGET = "DELETE FROM unset_chat_ticket_jti WHERE expires_at < ?"
JTI_BURN = "INSERT INTO unset_chat_ticket_jti (jti, expires_at) VALUES (?, ?) ON CONFLICT (jti) DO NOTHING"
GRANT_TABLE = (
    "CREATE TABLE IF NOT EXISTS unset_chat_friend_grant"
    " (inviter TEXT NOT NULL, invitee TEXT NOT NULL, expires_at BIGINT NOT NULL, PRIMARY KEY (inviter, invitee))"
)
GRANT_PUT = (
    "INSERT INTO unset_chat_friend_grant (inviter, invitee, expires_at) VALUES (?, ?, ?)"
    " ON CONFLICT (inviter, invitee) DO UPDATE SET expires_at = EXCLUDED.expires_at"
)
GRANT_FORGET = "DELETE FROM unset_chat_friend_grant WHERE expires_at < ?"
GRANT_TAKE = "DELETE FROM unset_chat_friend_grant WHERE inviter = ? AND invitee = ? AND expires_at >= ?"
UIA_SESSION = "SELECT method, uri, serverdict FROM ui_auth_sessions WHERE session_id = ?"
LIVE_BACKUP = "SELECT 1 FROM e2e_room_keys_versions WHERE user_id = ? AND deleted = 0 LIMIT 1"
CURRENT_BACKUP = "SELECT MAX(version) FROM e2e_room_keys_versions WHERE user_id = ? AND deleted = 0"
DEFAULT_KEY = (
    "SELECT 1 FROM account_data WHERE user_id = ? AND account_data_type = 'm.secret_storage.default_key' LIMIT 1"
)

LoginResult = tuple[str, Callable[[Any], Awaitable[None]] | None] | None


class Cursor(Protocol):
    def execute(self, sql: str, parameters: tuple[Any, ...] = ()) -> None: ...

    def fetchone(self) -> tuple[Any, ...] | None: ...

    def fetchall(self) -> list[tuple[Any, ...]]: ...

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
    txn.execute(GRANT_TABLE)


async def ensure_table(api: ModuleApi) -> bool:
    """Creates the module's tables if missing; whether they now surely exist."""
    try:
        await api.run_db_interaction("unset_chat_ticket_table", create_table)
        return True
    except Exception:  # noqa: BLE001
        # Two first requests create them at once and PostgreSQL refuses the second (pg_type's unique index); the
        # tables then exist, and a burn without them fails, which refuses the request.
        return False


def put_grant(txn: Cursor, inviter: str, invitee: str, now: int) -> None:
    txn.execute(GRANT_FORGET, (now,))
    txn.execute(GRANT_PUT, (inviter, invitee, now + FRIEND_GRANT_SECONDS))


def take_grant(txn: Cursor, inviter: str, invitee: str, now: int) -> bool:
    """Uses up a live grant for `inviter` to invite `invitee`; False when there is none."""
    txn.execute(GRANT_TABLE)
    txn.execute(GRANT_TAKE, (inviter, invitee, now))
    return txn.rowcount == 1


def burn(txn: Cursor, jti: str, exp: int, now: int) -> bool:
    """Records `jti` until `exp`; False when it was recorded before. A row past its exp can no longer match a token."""
    txn.execute(JTI_FORGET, (now - MAX_AHEAD_SECONDS,))
    txn.execute(JTI_BURN, (jti, exp))
    return txn.rowcount == 1


def uia_posts(txn: Cursor, session: str, path: re.Pattern[str], user_id: str) -> bool:
    """Whether UIA session `session` is a POST of `path` that `user_id`, signed in, started."""
    txn.execute(UIA_SESSION, (session,))
    row = txn.fetchone()
    if row is None or row[0] != "POST" or path.fullmatch(row[1].split("?")[0]) is None:
        return False
    return bool(json.loads(row[2]).get("request_user_id") == user_id)


def deactivates(txn: Cursor, session: str, user_id: str) -> bool:
    """Whether UIA session `session` is `user_id`'s POST of /account/deactivate."""
    return uia_posts(txn, session, DEACTIVATE, user_id)


def resets_vaultless(txn: Cursor, session: str, user_id: str) -> bool:
    """Whether UIA session `session` is `user_id`'s upload of cross-signing keys, with no live key backup and no vault
    key."""
    if not uia_posts(txn, session, DEVICE_SIGNING_UPLOAD, user_id):
        return False
    txn.execute(LIVE_BACKUP, (user_id,))
    if txn.fetchone() is not None:
        return False
    txn.execute(DEFAULT_KEY, (user_id,))
    return txn.fetchone() is None


def plain(value: Any) -> Any:
    """Synapse's frozen account data as plain dicts and lists, to compare and to write back."""
    if isinstance(value, Mapping):
        return {key: plain(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [plain(item) for item in value]
    return value


def current_backup(txn: Cursor, user_id: str) -> str | None:
    """The user's current key backup version, as the client API names it, or None."""
    txn.execute(CURRENT_BACKUP, (user_id,))
    row = txn.fetchone()
    return None if row is None or row[0] is None else str(row[0])


def public_key(path: str) -> VerifyKey:
    with open(path, encoding="ascii") as file:
        raw = file.read().strip()
    if not VALUE_43.fullmatch(raw):
        raise ValueError(f"{path}: a raw Ed25519 public key, base64url")
    return VerifyKey(b64url(raw))


class TicketLogin:
    """Loaded from homeserver.yaml `modules:` as unset_chat_policy.TicketLogin, with the three public keys' files."""

    def __init__(self, config: dict[str, Any], api: ModuleApi) -> None:
        if frozenset(config) != {"api_public_key_path", "door_public_key_path", "erase_public_key_path"}:
            raise ValueError(
                "unset_chat_policy.TicketLogin takes api_public_key_path, door_public_key_path and erase_public_key_path"
            )
        self.api = api
        self.table_ready = False
        self.archiving = DeferredLock()
        self.keys = {
            "api": public_key(config["api_public_key_path"]),
            "door": public_key(config["door_public_key_path"]),
            "erase": public_key(config["erase_public_key_path"]),
        }
        api.register_password_auth_provider_callbacks(
            auth_checkers={
                (DOOR_LOGIN, ("envelope", "session")): self.check_door,
                (RESET_LOGIN, ("envelope", "session")): self.check_reset,
                (ERASE_LOGIN, ("ticket", "session")): self.check_erase,
                (FORCE_RESET_LOGIN, ("envelope", "session")): self.check_force_reset,
            }
        )
        api.register_web_resource(SERVER_LOGIN_PATH, ServerLogin(self))
        api.register_web_resource(ARCHIVE_PATH, ArchiveVault(self))
        api.register_web_resource(FRIEND_PATH, Friend(self))

    def door_ticket(self, login_dict: dict[str, Any], now: int, inner: Form = SIGN_IN_TICKET) -> dict[str, Any] | None:
        """The ticket inside the door's envelope, read as `inner`; else None."""
        envelope = read_token(self.keys, login_dict.get("envelope"), DOOR_ENVELOPE, now)
        return None if envelope is None else read_token(self.keys, envelope["ticket"], inner, now)

    async def check_door(self, username: str, login_type: str, login_dict: dict[str, Any]) -> LoginResult:
        now = int(time.time())
        if login_dict.get("session") != DOOR_SESSION:
            return None
        ticket = self.door_ticket(login_dict, now)
        # A `reset` ticket passes only the cross-signing reset's UIA (check_reset), never a sign-in.
        if ticket is None or ticket["gate"] == "reset":
            return None
        return await self.sign_in(username, ticket, now)

    async def check_reset(self, username: str, login_type: str, login_dict: dict[str, Any]) -> LoginResult:
        now = int(time.time())
        ticket = self.door_ticket(login_dict, now)
        session = login_dict.get("session")
        if ticket is None or ticket["gate"] != "reset" or not isinstance(session, str) or len(session) > 64:
            return None
        user_id = self.api.get_qualified_user_id(ticket["localpart"])
        if self.api.get_qualified_user_id(username) != user_id:
            return None
        if not await self.api.run_db_interaction("unset_chat_reset_session", resets_vaultless, session, user_id):
            return None
        return await self.sign_in(username, ticket, now, register=False)

    async def check_erase(self, username: str, login_type: str, login_dict: dict[str, Any]) -> LoginResult:
        now = int(time.time())
        ticket = read_token(self.keys, login_dict.get("ticket"), ERASE_TICKET, now)
        session = login_dict.get("session")
        if ticket is None or not isinstance(session, str) or len(session) > 64:
            return None
        user_id = self.api.get_qualified_user_id(ticket["localpart"])
        if not await self.api.run_db_interaction("unset_chat_erase_session", deactivates, session, user_id):
            return None
        return await self.sign_in(username, ticket, now, register=False)

    async def check_force_reset(self, username: str, login_type: str, login_dict: dict[str, Any]) -> LoginResult:
        now = int(time.time())
        ticket = self.door_ticket(login_dict, now, FORCE_RESET_TICKET)
        session = login_dict.get("session")
        if ticket is None or not isinstance(session, str) or len(session) > 64:
            return None
        user_id = self.api.get_qualified_user_id(ticket["localpart"])
        uploads = await self.api.run_db_interaction(
            "unset_chat_force_reset_session", uia_posts, session, DEVICE_SIGNING_UPLOAD, user_id
        )
        if not uploads:
            return None
        return await self.sign_in(username, ticket, now, register=False)

    async def server_login(self, token: object) -> str | None:
        """A login token for the server ticket's user, made if new; None for a ticket refused or used before."""
        now = int(time.time())
        ticket = read_token(self.keys, token, SERVER_TICKET, now)
        if ticket is None:
            return None
        signed_in = await self.sign_in(ticket["localpart"], ticket, now)
        return None if signed_in is None else await self.api.create_login_token(signed_in[0], LOGIN_TOKEN_MS)

    async def archive_vault(self, token: object) -> int:
        """Appends the member's current vault to the archive: 200 (also when there is none, or it is already there), 403
        for an envelope refused or used before, 409 for a default key whose description is missing."""
        now = int(time.time())
        envelope = read_token(self.keys, token, ARCHIVE_ENVELOPE, now)
        if envelope is None:
            return 403
        await self.ensure_table()
        if not await self.api.run_db_interaction("unset_chat_ticket_burn", burn, envelope["jti"], envelope["exp"], now):
            return 403
        user_id = self.api.get_qualified_user_id(envelope["localpart"])
        data = self.api.account_data_manager
        await self.archiving.acquire()
        try:
            default = await data.get_global(user_id, "m.secret_storage.default_key")
            key_id = default.get("key") if default is not None else None
            if not isinstance(key_id, str) or key_id == "":
                return 200
            key = await data.get_global(user_id, f"m.secret_storage.key.{key_id}")
            if key is None:
                return 409
            secrets = {name: await data.get_global(user_id, name) for name in VAULT_SECRETS}
            version = await self.api.run_db_interaction("unset_chat_current_backup", current_backup, user_id)
            entry = plain({"key_id": key_id, "key": key, "secrets": secrets, "backup_version": version})
            archive = await data.get_global(user_id, ARCHIVE_TYPE)
            listed = archive.get("vaults") if archive is not None else None
            vaults = plain(listed) if isinstance(listed, (list, tuple)) else []
            # Compared whole, not by key id: an entry planted under the current key id never stands in for the real one.
            if entry not in vaults:
                await data.put_global(user_id, ARCHIVE_TYPE, {"vaults": [*vaults, entry]})
            return 200
        finally:
            self.archiving.release()

    async def friend(self, token: object) -> bool:
        """Lets the next invite from the ticket's member to its `friend` in FRIEND_GRANT_SECONDS skip the request."""
        now = int(time.time())
        ticket = read_token(self.keys, token, FRIEND_TICKET, now)
        if ticket is None:
            return False
        await self.ensure_table()
        if not await self.api.run_db_interaction("unset_chat_ticket_burn", burn, ticket["jti"], ticket["exp"], now):
            return False
        inviter = self.api.get_qualified_user_id(ticket["localpart"])
        invitee = self.api.get_qualified_user_id(ticket["friend"])
        await self.api.run_db_interaction("unset_chat_friend_grant", put_grant, inviter, invitee, now)
        return True

    async def sign_in(self, username: str, ticket: dict[str, Any], now: int, register: bool = True) -> LoginResult:
        user_id = self.api.get_qualified_user_id(ticket["localpart"])
        if self.api.get_qualified_user_id(username) != user_id:
            return None
        await self.ensure_table()
        if not await self.api.run_db_interaction("unset_chat_ticket_burn", burn, ticket["jti"], ticket["exp"], now):
            return None
        if await self.api.check_user_exists(user_id) is None:
            if not register:
                return None
            try:
                await self.api.register_user(ticket["localpart"])
            except SynapseError:
                # Two first sign-ins at once: the other one registered the user.
                if await self.api.check_user_exists(user_id) is None:
                    raise
        return user_id, None

    async def ensure_table(self) -> None:
        if not self.table_ready:
            self.table_ready = await ensure_table(self.api)


class ServerLogin(DirectServeJsonResource):
    """`POST {ticket}`: the API's server ticket for an `m.login.token`, `{login_token}`; 403 for any other body."""

    def __init__(self, login: TicketLogin) -> None:
        super().__init__()
        self.login = login

    async def _async_render_POST(self, request: SynapseRequest) -> tuple[int, dict[str, str]]:
        body = parse_json_object_from_request(request)
        token = await self.login.server_login(body.get("ticket")) if frozenset(body) == {"ticket"} else None
        if token is None:
            return 403, {"errcode": "M_FORBIDDEN", "error": "Invalid ticket"}
        return 200, {"login_token": token}


class ArchiveVault(DirectServeJsonResource):
    """`POST {envelope}`: the door's `archive_vault` envelope; 200 `{}`, else 403 or 409 (TicketLogin.archive_vault)."""

    def __init__(self, login: TicketLogin) -> None:
        super().__init__()
        self.login = login

    async def _async_render_POST(self, request: SynapseRequest) -> tuple[int, dict[str, str]]:
        body = parse_json_object_from_request(request)
        status = await self.login.archive_vault(body.get("envelope")) if frozenset(body) == {"envelope"} else 403
        if status == 403:
            return 403, {"errcode": "M_FORBIDDEN", "error": "Invalid envelope"}
        if status == 409:
            return 409, {"errcode": "M_UNKNOWN", "error": "Vault key missing"}
        return 200, {}


class Friend(DirectServeJsonResource):
    """`POST {ticket}`: the API's `friend` ticket (TicketLogin.friend); 200 `{}`, else 403."""

    def __init__(self, login: TicketLogin) -> None:
        super().__init__()
        self.login = login

    async def _async_render_POST(self, request: SynapseRequest) -> tuple[int, dict[str, str]]:
        body = parse_json_object_from_request(request)
        if frozenset(body) != {"ticket"} or not await self.login.friend(body.get("ticket")):
            return 403, {"errcode": "M_FORBIDDEN", "error": "Invalid ticket"}
        return 200, {}
