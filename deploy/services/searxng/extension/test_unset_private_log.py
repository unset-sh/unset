"""What SearXNG's log keeps of an address, on synthetic native interfaces; no network."""

import importlib.util
import io
import logging
from pathlib import Path
from types import ModuleType, SimpleNamespace
import sys
import unittest
from unittest.mock import patch


class PrivateLogTests(unittest.TestCase):
    def setUp(self):
        plugins = ModuleType("searx.plugins")

        class Plugin:
            def __init__(self, config):
                self.config = config

        plugins.Plugin = Plugin
        plugins.PluginInfo = lambda **values: SimpleNamespace(**values)
        modules = patch.dict(sys.modules, {"searx": ModuleType("searx"), "searx.plugins": plugins})
        modules.start()
        self.addCleanup(modules.stop)
        path = Path(__file__).with_name("unset_private_log.py")
        spec = importlib.util.spec_from_file_location("unset_private_log", path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)

        # The root logger as SearXNG sets it up: one handler that every engine's logger reaches.
        self.written = io.StringIO()
        handler = logging.StreamHandler(self.written)
        handler.setFormatter(logging.Formatter("%(levelname)s:%(name)s: %(message)s"))
        handlers = patch.object(logging.root, "handlers", [handler])
        handlers.start()
        self.addCleanup(handlers.stop)
        self.assertTrue(module.SXNGPlugin(SimpleNamespace(active=True)).init(SimpleNamespace()))
        self.logger = logging.getLogger("searx.network.brave")

    def test_a_refused_request_names_the_engine_and_its_host_and_not_the_query(self):
        self.logger.warning("HTTP Request failed: GET https://engine.example/search?q=a+secret&source=web")
        self.assertEqual(
            self.written.getvalue(),
            "WARNING:searx.network.brave: HTTP Request failed: GET https://engine.example/…\n",
        )

    def test_a_query_in_the_path_or_in_arguments_is_left_out_too(self):
        self.logger.error("failed: %s", "http://engine.example:8080/find/a%20secret/1")
        self.assertEqual(self.written.getvalue(), "ERROR:searx.network.brave: failed: http://engine.example:8080/…\n")

    def test_so_is_one_that_an_exception_quotes(self):
        try:
            raise ValueError("Client error '403' for url 'https://engine.example/?q=a+secret'")
        except ValueError:
            self.logger.exception("Error")
        self.assertIn("ValueError: Client error '403' for url 'https://engine.example/…'", self.written.getvalue())
        self.assertNotIn("secret", self.written.getvalue())

    def test_a_line_without_an_address_is_as_it_was(self):
        self.logger.error("engine timeout")
        self.assertEqual(self.written.getvalue(), "ERROR:searx.network.brave: engine timeout\n")


if __name__ == "__main__":
    unittest.main()
