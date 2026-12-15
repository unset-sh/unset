"""Synthetic tests of the native hook contract; no network or real secret access."""

import importlib.util
import json
from pathlib import Path
from types import ModuleType, SimpleNamespace
import sys
import unittest
from unittest.mock import patch


class Result:
    """Typed-result shape: only existing fields can be assigned."""

    def __init__(self, **fields):
        self.fields = fields

    def as_dict(self):
        return dict(self.fields)

    def __setitem__(self, field, value):
        if field not in self.fields:
            raise AttributeError(field)
        self.fields[field] = value


class JsonImageTests(unittest.TestCase):
    def setUp(self):
        self.enabled = True
        self.signed = []
        searx = ModuleType("searx")
        searx.get_setting = lambda key: {"server.image_proxy": self.enabled, "search.languages": ["all", "en", "fr"], "search.default_lang": "fr"}.get(key)
        plugins = ModuleType("searx.plugins")

        class Plugin:
            def __init__(self, config):
                self.config = config

        plugins.Plugin = Plugin
        plugins.PluginInfo = lambda **values: SimpleNamespace(**values)
        engines = ModuleType("searx.engines")
        engines.engines = {
            "normal": SimpleNamespace(api_key="synthetic-do-not-export"),
            "dictionary": SimpleNamespace(engine_type="online_dictionary", password="synthetic-do-not-export"),
        }
        webapp = ModuleType("searx.webapp")

        def image_proxify(url):
            self.signed.append(url)
            return "/image_proxy?native-signed=" + str(len(self.signed))

        webapp.image_proxify = image_proxify
        self.modules = patch.dict(sys.modules, {"searx": searx, "searx.plugins": plugins, "searx.engines": engines, "searx.webapp": webapp})
        self.modules.start()
        self.addCleanup(self.modules.stop)
        spec = importlib.util.spec_from_file_location("unset_json_images", Path(__file__).with_name("unset_json_images.py"))
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        self.plugin = module.SXNGPlugin(SimpleNamespace(active=True))

    def run_hook(self, *results, format="json"):
        search = SimpleNamespace(result_container=SimpleNamespace(main_results_map=dict(enumerate(results))))
        self.plugin.post_search(SimpleNamespace(form={"format": format}), search)

    def test_native_config_header_reports_operator_gate_only(self):
        callbacks = []
        app = SimpleNamespace(after_request=lambda callback: callbacks.append(callback))
        self.assertTrue(self.plugin.init(app))
        flask = ModuleType("flask")
        flask.request = SimpleNamespace(endpoint="config")
        flask.current_app = SimpleNamespace(json=SimpleNamespace(dumps=json.dumps))
        with patch.dict(sys.modules, {"flask": flask}):
            for enabled in (False, True):
                self.enabled = enabled
                response = SimpleNamespace(headers={}, status_code=200, get_json=lambda **_: {"engines": []}, set_data=lambda body: setattr(response, "body", body))
                callbacks[0](response)
                self.assertEqual(response.headers["X-Unset-Image-Proxy"], str(enabled).lower())
                self.assertEqual(json.loads(response.body), {"engines": [], "search_languages": ["all", "en", "fr"], "default_search_language": "fr"})
            flask.request.endpoint = "search"
            response = SimpleNamespace(headers={}, status_code=200, get_json=lambda **_: {"engines": []}, set_data=lambda body: setattr(response, "body", body))
            callbacks[0](response)
            self.assertEqual(response.headers, {})

    def test_native_catalog_exposes_only_engine_type_from_registered_engine(self):
        callbacks = []
        self.plugin.init(SimpleNamespace(after_request=lambda callback: callbacks.append(callback)))
        flask = ModuleType("flask")
        flask.request = SimpleNamespace(endpoint="config")
        flask.current_app = SimpleNamespace(json=SimpleNamespace(dumps=json.dumps))
        config = {"engines": [
            {"name": "normal", "enabled": False},
            {"name": "dictionary", "enabled": True},
            {"name": "unknown", "enabled": False},
        ]}
        response = SimpleNamespace(headers={}, status_code=200, get_json=lambda **_: config, set_data=lambda body: setattr(response, "body", body))
        with patch.dict(sys.modules, {"flask": flask}):
            callbacks[0](response)
        self.assertEqual(json.loads(response.body)["engines"], [
            {"name": "normal", "enabled": False, "engine_type": "online"},
            {"name": "dictionary", "enabled": True, "engine_type": "online_dictionary"},
            {"name": "unknown", "enabled": False},
        ])
        self.assertNotIn("synthetic-do-not-export", response.body)

    def test_signs_existing_fields_and_retains_destination(self):
        result = Result(url="https://page.example/", img_src="https://media.example/full.jpg", thumbnail="//media.example/thumb.jpg")
        self.run_hook(result)
        self.assertEqual(self.signed, ["https://media.example/full.jpg", "https://media.example/thumb.jpg"])
        self.assertEqual(result.fields["url"], "https://page.example/")
        self.assertEqual(result.fields["img_src"], "/image_proxy?native-signed=1")
        self.assertEqual(result.fields["thumbnail"], "/image_proxy?native-signed=2")

    def test_native_image_thumbnail_src_is_signed(self):
        result = Result(img_src="https://media.example/full.jpg", thumbnail="", thumbnail_src="https://media.example/small.jpg")
        self.run_hook(result)
        self.assertEqual(self.signed, ["https://media.example/full.jpg", "https://media.example/small.jpg"])
        self.assertEqual(result.fields["thumbnail_src"], "/image_proxy?native-signed=2")

    def test_disabled_operator_gate_does_not_sign(self):
        self.enabled = False
        result = Result(img_src="https://media.example/full.jpg")
        self.run_hook(result)
        self.assertEqual(self.signed, [])
        self.assertEqual(result.fields["img_src"], "https://media.example/full.jpg")

    def test_html_remains_for_native_template_proxying(self):
        result = Result(img_src="https://media.example/full.jpg")
        self.run_hook(result, format="html")
        self.assertEqual(self.signed, [])
        self.assertEqual(result.fields["img_src"], "https://media.example/full.jpg")

    def test_invalid_media_is_omitted_without_signing(self):
        for url in ["data:image/png;base64,AAAA", "javascript:x", "/relative", "https://user:password@host.example/a", "https://host.example/\nimage", "https://[bad"]:
            result = Result(img_src=url)
            self.run_hook(result)
            self.assertEqual(result.fields["img_src"], "")
        self.assertEqual(self.signed, [])

    def test_absent_optional_values_do_not_add_fields(self):
        result = Result(url="https://page.example/", thumbnail=None)
        self.run_hook(result)
        self.assertEqual(result.fields, {"url": "https://page.example/", "thumbnail": None})
        self.assertEqual(self.signed, [])


if __name__ == "__main__":
    unittest.main()
