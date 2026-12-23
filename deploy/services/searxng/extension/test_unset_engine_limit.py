"""The cap on engines per search, on synthetic native interfaces; no network."""

import importlib.util
from pathlib import Path
from types import ModuleType, SimpleNamespace
import sys
import unittest
from unittest.mock import patch


class EngineLimitTests(unittest.TestCase):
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
        path = Path(__file__).with_name("unset_engine_limit.py")
        spec = importlib.util.spec_from_file_location("unset_engine_limit", path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        self.plugin = module.SXNGPlugin(SimpleNamespace(active=True))

    def asked(self, count):
        query = SimpleNamespace(engineref_list=[f"engine{number}" for number in range(count)])
        self.assertTrue(self.plugin.pre_search(SimpleNamespace(), SimpleNamespace(search_query=query)))
        return query.engineref_list

    def test_a_search_asks_the_first_twelve_engines_it_names(self):
        self.assertEqual(self.asked(60), [f"engine{number}" for number in range(12)])

    def test_a_search_of_twelve_or_fewer_is_left_as_it_is(self):
        self.assertEqual(len(self.asked(12)), 12)
        self.assertEqual(self.asked(1), ["engine0"])


if __name__ == "__main__":
    unittest.main()
