"""Keep what members search for out of SearXNG's log.

When an engine refuses a request, SearXNG logs the whole address, and the query is in it. A traceback can quote one too.
SearXNG has no setting for this, so every line keeps an address only as far as its host. Pinned API: searxng/searxng
21ec6283b, network.network.Network.patch_response, plugins._core.Plugin.init; it runs once, before the
first search.
"""

import logging
import re

from searx.plugins import Plugin, PluginInfo

ADDRESS = re.compile(r"(https?://[^/?#\s'\"]+)[/?#][^\s'\"]*")


class HostsOnly(logging.Formatter):
    """Formats as `inner` does, traceback included, and then shortens every address in the text."""

    def __init__(self, inner):
        super().__init__()
        self.inner = inner

    def format(self, record):
        return ADDRESS.sub(r"\1/…", self.inner.format(record))


class SXNGPlugin(Plugin):
    id = "unset_private_log"

    def __init__(self, plg_cfg):
        super().__init__(plg_cfg)
        self.info = PluginInfo(
            id=self.id,
            name="Unset private log",
            description="Log addresses without what was searched for.",
        )

    def init(self, app):
        for handler in logging.root.handlers:
            handler.setFormatter(HostsOnly(handler.formatter or logging.Formatter()))
        return True
