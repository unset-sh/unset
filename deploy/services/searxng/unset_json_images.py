"""Expose SearXNG's own signed image URLs in JSON, without exporting its key.

Pinned API: searxng/searxng 21ec6283b, plugins._core.Plugin.post_search and
webapp.image_proxify. No HTTP client, signing implementation or custom result type.
"""

from urllib.parse import urlsplit

from searx import get_setting
from searx.plugins import Plugin, PluginInfo


class SXNGPlugin(Plugin):
    id = "unset_json_images"

    def __init__(self, plg_cfg):
        super().__init__(plg_cfg)
        self.info = PluginInfo(
            id=self.id,
            name="Unset JSON image proxy",
            description="Use native signed image proxy links in JSON responses.",
        )

    def init(self, app):
        @app.after_request
        def image_proxy_capability(response):
            from flask import current_app, request

            if request.endpoint == "config" and response.status_code == 200:
                from searx.engines import engines

                # Native /config omits the instance allowlist and default language.
                # Expose only these non-secret settings alongside its own engine traits.
                # Non-online engines need specialised inputs or answer rendering Unset does not provide yet.
                config = response.get_json(silent=True)
                if isinstance(config, dict):
                    config["search_languages"] = get_setting("search.languages")
                    config["default_search_language"] = get_setting("search.default_lang")
                    entries = config.get("engines")
                    for entry in entries if isinstance(entries, list) else []:
                        if not isinstance(entry, dict):
                            continue
                        name = entry.get("name")
                        engine = engines.get(name) if isinstance(name, str) else None
                        if engine is not None:
                            entry["engine_type"] = getattr(engine, "engine_type", "online")
                    response.set_data(current_app.json.dumps(config))
                response.headers["X-Unset-Image-Proxy"] = (
                    "true" if get_setting("server.image_proxy") else "false"
                )
            return response

        return True

    def post_search(self, request, search):
        # The server setting is an operator gate, not something a query preference can enable.
        if request.form.get("format") != "json" or not get_setting("server.image_proxy"):
            return
        # Import after webapp initialization; a top-level import would create a cycle.
        from searx.webapp import image_proxify

        # get_ordered_results() closes the container before subsequent post-search plugins run.
        for result in search.result_container.main_results_map.values():
            fields = result.as_dict()
            for field in ("img_src", "thumbnail", "thumbnail_src"):
                value = fields.get(field)
                if not isinstance(value, str) or not value:
                    continue
                if value.startswith("//"):
                    value = "https:" + value
                try:
                    url = urlsplit(value)
                    valid = (
                        url.scheme in ("http", "https")
                        and bool(url.hostname)
                        and not url.username
                        and not url.password
                        and not any(ord(char) < 32 or ord(char) == 127 for char in value)
                    )
                except ValueError:
                    valid = False
                # Invalid media must not survive as a directly loadable data:/other scheme.
                result[field] = image_proxify(value) if valid else ""
