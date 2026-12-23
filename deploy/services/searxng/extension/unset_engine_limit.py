"""Hold every search to a bounded number of engines, however they were chosen.

A query can name engines and whole categories itself (!name, !category), and SearXNG then asks those instead of the
ones in the request, so only here is the list final. Pinned API: searxng/searxng 21ec6283b,
plugins._core.Plugin.pre_search and search.models.SearchQuery.engineref_list.
"""

from searx.plugins import Plugin, PluginInfo

# The API's MAX_ENGINES_ASKED and web's MAX_SEARCH_SOURCES (../engine-limit.test.ts compares them).
MAX_ENGINES = 12


class SXNGPlugin(Plugin):
    id = "unset_engine_limit"

    def __init__(self, plg_cfg):
        super().__init__(plg_cfg)
        self.info = PluginInfo(
            id=self.id,
            name="Unset engine limit",
            description="Ask at most 12 engines per search.",
        )

    def pre_search(self, request, search):
        query = search.search_query
        query.engineref_list = query.engineref_list[:MAX_ENGINES]
        return True
