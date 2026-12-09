"""Empties Synapse's local media folder of files the bucket already holds, every CHECK_MS, past MAX_AGE_S. Why that is
safe is in docs/modules.md.
"""

import logging
import os
import time
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from synapse.module_api import ModuleApi

logger = logging.getLogger(__name__)
MAX_AGE_S = 60
CHECK_MS = 10 * 1000


def evict(root: str, older_than: float) -> None:
    for folder, _, files in os.walk(root):
        for name in files:
            path = os.path.join(folder, name)
            try:
                if os.lstat(path).st_mtime < older_than:
                    os.remove(path)
            except FileNotFoundError:
                pass
            except OSError as error:
                logger.warning("media cache: could not remove a file: %s", error.strerror)


class MediaCache:
    """Loaded from homeserver.yaml `modules:` as unset_chat_policy.MediaCache, config `{path: <media_store_path>}`."""

    def __init__(self, config: dict[str, Any], api: "ModuleApi") -> None:
        if frozenset(config) != {"path"} or not isinstance(config["path"], str):
            raise ValueError("unset_chat_policy.MediaCache takes exactly `path`, the media_store_path")
        self.api = api
        self.root = config["path"]
        api.looping_background_call(self.sweep, CHECK_MS, desc="unset_chat_media_cache")

    async def sweep(self) -> None:
        await self.api.defer_to_thread(evict, self.root, time.time() - MAX_AGE_S)
