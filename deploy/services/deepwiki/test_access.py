"""Repository allow-list. No daemon and no real secret. Traefik's routes are checked by validate.py."""

import os
import unittest
from unittest import mock

import repo_policy


class PolicyTests(unittest.TestCase):
    def test_github_targets_and_the_one_snapshot_root(self):
        repo_policy.allow_target("https://github.com/unset-sh/unset")
        repo_policy.allow_target("https://github.com/AsyncFuncAI/deepwiki-open")
        for rejected in (
            "http://github.com/unset-sh/unset",
            "https://github.com/unset-sh/unset/tree/main",
            "https://github.com/unset-sh/unset.git",
            "https://user:token@github.com/unset-sh/unset",
            "/tmp/other",
            "https://gitlab.com/unset-sh/unset",
        ):
            with self.assertRaises(repo_policy.PolicyError):
                repo_policy.allow_target(rejected)
        root = "/source/unset-f561ef3c740d24a423339a6d240d391ede24584f-3d704a112cb9"
        with mock.patch.dict(os.environ, {"DEEPWIKI_PRIVATE_SOURCE_ROOT": root}):
            repo_policy.allow_target(root)
            with self.assertRaises(repo_policy.PolicyError):
                repo_policy.allow_target(root + "/secret")
            with self.assertRaises(repo_policy.PolicyError):
                repo_policy.allow_target(root + "-other")
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("DEEPWIKI_PRIVATE_SOURCE_ROOT", None)
            with self.assertRaises(repo_policy.PolicyError):
                repo_policy.allow_target(root)


if __name__ == "__main__":
    unittest.main()
