"""Deletes a member's uploads, for the API: one sent file when its message is deleted, or all of them at "Delete my
message history" and at erasure.

`POST /_synapse/client/unset/media/delete {ticket}` (`register_web_resource`, docs/modules/writing_a_module.md). The
ticket is the API's, signed with its erase key (kid `erase`, aud `chat-server`, exactly `localpart`, `cmd` and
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
"""

import os
import re
import shutil
import time
from typing import Any

from synapse.module_api import DirectServeJsonResource, ModuleApi, SynapseRequest, parse_json_object_from_request

from unset_chat_policy.ticket_login import LOCALPART, Cursor, burn, create_table, public_key, read_token

# shortcut: our own media deletion until Synapse implements MSC3911 (linking media to events, https://github.com/matrix-org/matrix-spec-proposals/pull/3911); switch to it then.
MEDIA_DELETE_PATH = "/_synapse/client/unset/media/delete"
BATCH = 100
MEDIA_ID = re.compile(r"[A-Za-z]{24}")
MEDIA_TICKET = (
    "erase",
    "chat-server",
    {
        "localpart": LOCALPART,
        "cmd": re.compile(r"list_media|delete_media"),
        "media": re.compile(rf"\*|[A-Za-z]{{24}}(?: [A-Za-z]{{24}}){{0,{BATCH - 1}}}"),
    },
)

OLDEST = "SELECT media_id FROM local_media_repository WHERE user_id = ? ORDER BY created_ts, media_id LIMIT ?"
OWNER = "SELECT user_id FROM local_media_repository WHERE media_id = ?"
DELETE_ROW = "DELETE FROM local_media_repository WHERE media_id = ? AND user_id = ?"
DELETE_THUMBNAILS = "DELETE FROM local_media_repository_thumbnails WHERE media_id = ?"


def key_of(media_id: str) -> str:
    return f"local_content/{media_id[0:2]}/{media_id[2:4]}/{media_id[4:]}"


def owned(txn: Cursor, user_id: str, media: str) -> list[str] | None:
    """The user's uploads among `media` (or their oldest BATCH for `*`); None when one is someone else's."""
    if media == "*":
        txn.execute(OLDEST, (user_id, BATCH))
        return [row[0] for row in txn.fetchall() if MEDIA_ID.fullmatch(row[0])]
    found = []
    for media_id in media.split(" "):
        txn.execute(OWNER, (media_id,))
        row = txn.fetchone()
        if row is None:
            continue
        if row[0] != user_id:
            return None
        found.append(media_id)
    return found


def delete_rows(txn: Cursor, user_id: str, media: str) -> list[str] | None:
    ids = owned(txn, user_id, media)
    if ids is None:
        return None
    for media_id in ids:
        txn.execute(DELETE_ROW, (media_id, user_id))
        txn.execute(DELETE_THUMBNAILS, (media_id,))
    return ids


def delete_files(root: str, ids: list[str]) -> None:
    for media_id in ids:
        try:
            os.remove(os.path.join(root, key_of(media_id)))
        except FileNotFoundError:
            pass
        shutil.rmtree(
            os.path.join(root, "local_thumbnails", media_id[0:2], media_id[2:4], media_id[4:]), ignore_errors=True
        )


class MediaDelete:
    """Loaded from homeserver.yaml `modules:` as unset_chat_policy.MediaDelete, config `{path, erase_public_key_path}`:
    media_store_path and the API's erase key."""

    def __init__(self, config: dict[str, Any], api: ModuleApi) -> None:
        if frozenset(config) != {"path", "erase_public_key_path"}:
            raise ValueError("unset_chat_policy.MediaDelete takes exactly path and erase_public_key_path")
        self.api = api
        self.root: str = config["path"]
        self.keys = {"erase": public_key(config["erase_public_key_path"])}
        self.table_ready = False
        api.register_web_resource(MEDIA_DELETE_PATH, MediaDeleteResource(self))

    async def answer(self, token: object) -> dict[str, Any] | None:
        now = int(time.time())
        ticket = read_token(self.keys, token, MEDIA_TICKET, now)
        if ticket is None or (ticket["cmd"] == "delete_media" and ticket["media"] == "*"):
            return None
        if not self.table_ready:
            await self.api.run_db_interaction("unset_chat_ticket_table", create_table)
            self.table_ready = True
        if not await self.api.run_db_interaction("unset_chat_ticket_burn", burn, ticket["jti"], ticket["exp"], now):
            return None
        user_id = self.api.get_qualified_user_id(ticket["localpart"])
        if ticket["cmd"] == "list_media":
            ids = await self.api.run_db_interaction("unset_chat_media_owned", owned, user_id, ticket["media"])
            return None if ids is None else {"media": [{"media_id": i, "key": key_of(i)} for i in ids]}
        ids = await self.api.run_db_interaction("unset_chat_media_delete", delete_rows, user_id, ticket["media"])
        if ids is None:
            return None
        await self.api.defer_to_thread(delete_files, self.root, ids)
        return {"deleted": ids}


class MediaDeleteResource(DirectServeJsonResource):
    """`POST {ticket}`: MediaDelete.answer's body, or 403 for a ticket refused, used before, or naming another's upload."""

    def __init__(self, media: MediaDelete) -> None:
        super().__init__()
        self.media = media

    async def _async_render_POST(self, request: SynapseRequest) -> tuple[int, dict[str, Any]]:
        body = parse_json_object_from_request(request)
        answer = await self.media.answer(body.get("ticket")) if frozenset(body) == {"ticket"} else None
        if answer is None:
            return 403, {"errcode": "M_FORBIDDEN", "error": "Invalid ticket"}
        return 200, answer
