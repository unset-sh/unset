"""The broker accepts one fixed call and rejects every other shape."""

import importlib.util
from pathlib import Path
import unittest

SPEC = importlib.util.spec_from_file_location("deepwiki_broker", Path(__file__).with_name("broker.py"))
broker = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(broker)


class BrokerTests(unittest.TestCase):
    def test_only_the_fixed_call_is_accepted(self):
        payload = {
            "prompt": "Synthetic",
            "scope": "wiki",
            "repo_url": "https://github.com/AsyncFuncAI/deepwiki-open",
            "model": "gpt-6.2-sol",
        }
        scope, repo, prompt = broker.accept_call(payload, "gpt-6.2-sol", payload["repo_url"])
        self.assertEqual((scope, repo, prompt), ("wiki", payload["repo_url"], "Synthetic"))
        for extra in (
            {**payload, "api_key": "synthetic"},
            {**payload, "model": "other"},
            {**payload, "scope": "chat"},
            {"prompt": "Synthetic"},
        ):
            with self.assertRaises(broker.BrokerRefusal):
                broker.accept_call(extra, "gpt-6.2-sol", payload["repo_url"])


if __name__ == "__main__":
    unittest.main()
