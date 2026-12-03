"""Empties Synapse's local media folder of files the bucket already holds.

synapse-s3-storage-provider 1.7.0 uploads each file from media_store_path (s3_storage_provider.py store_file), so
Synapse keeps a local copy of every upload. With `store_synchronous: true` an upload answers only once the bucket has
the file, so any local file older than an upload's lifetime is a cache, and a download of a missing one streams from
the bucket (synapse/media/media_storage.py fetch_media). Every CHECK_MS this deletes files older than MAX_AGE_S;
compose.yaml caps the folder's size. Uses ModuleApi.looping_background_call and defer_to_thread
(synapse/module_api/__init__.py, Synapse 1.165.0).
"""

import os
import time
from typing import Any

from synapse.module_api import ModuleApi

MAX_AGE_S = 10 * 60
CHECK_MS = 60 * 1000


def evict(root: str, older_than: float) -> None:
    for folder, _, files in os.walk(root):
        for name in files:
            path = os.path.join(folder, name)
            try:
                if os.lstat(path).st_mtime < older_than:
                    os.remove(path)
            except FileNotFoundError:
                pass


class MediaCache:
    """Loaded from homeserver.yaml `modules:` as unset_chat_policy.MediaCache, config `{path: <media_store_path>}`."""

    def __init__(self, config: dict[str, Any], api: ModuleApi) -> None:
        if frozenset(config) != {"path"} or not isinstance(config["path"], str):
            raise ValueError("unset_chat_policy.MediaCache takes exactly `path`, the media_store_path")
        self.api = api
        self.root = config["path"]
        api.looping_background_call(self.sweep, CHECK_MS, desc="unset_chat_media_cache")

    async def sweep(self) -> None:
        await self.api.defer_to_thread(evict, self.root, time.time() - MAX_AGE_S)
