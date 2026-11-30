#!/usr/bin/env python3
"""The read-only fga wrapper accepts offline model commands and refuses everything else."""

import importlib.util
from pathlib import Path
import os
import subprocess
import sys
import unittest

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("read_only", HERE / "read-only.py")
wrapper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(wrapper)


def refused(*arguments):
    with unittest.TestCase().assertRaises(SystemExit) as caught:
        wrapper.build_arguments(list(arguments))
    return str(caught.exception)


class AcceptTests(unittest.TestCase):
    def test_validate_a_model(self):
        built = wrapper.build_arguments(["model", "validate", "--file", "packages/access/model/fga.mod"])
        self.assertEqual(
            built,
            ["model", "validate", "--file=packages/access/model/fga.mod", "--config", "/dev/null"],
        )

    def test_test_with_a_glob_and_an_equals_flag(self):
        built = wrapper.build_arguments(["model", "test", "--tests=packages/access/**/*.fga.yaml", "--verbose"])
        self.assertIn("--verbose", built)
        self.assertEqual(built[-2:], ["--config", "/dev/null"])

    def test_transform_with_formats(self):
        built = wrapper.build_arguments(
            ["model", "transform", "--file", "m.json", "--input-format", "json", "--output-format", "fga"]
        )
        self.assertIn("--output-format=fga", built)


class RefuseTests(unittest.TestCase):
    def test_commands_that_write_or_read_a_store(self):
        for command in (
            ["model", "write", "--file", "m.fga"],
            ["store", "create"],
            ["tuple", "write", "--file", "t.json"],
            ["query", "check"],
            ["model"],
            [],
        ):
            self.assertIn("allowed commands", refused(*command), command)

    def test_server_and_credential_flags(self):
        for flag in ("--api-url", "--store-id", "--api-token", "--client-secret", "--config", "--allow-external-files"):
            self.assertIn("flag not allowed", refused("model", "test", "--tests", "t.yaml", flag, "x"), flag)

    def test_paths_outside_the_repository(self):
        for value in ("/etc/passwd", "../outside.fga", "packages/../../x", "-x"):
            message = refused("model", "validate", "--file", value)
            self.assertTrue("leaves the repository" in message or "looks like a flag" in message or "'..'" in message, value)

    def test_a_symlink_that_leaves_the_repository(self):
        link = wrapper.ROOT / ".agents/tools/fga/.escape-test"
        try:
            link.symlink_to("/etc")
            self.assertIn("leaves the repository", refused("model", "validate", "--file", ".agents/tools/fga/.escape-test/passwd"))
        finally:
            if link.is_symlink():
                link.unlink()

    def test_standard_input_and_bad_values(self):
        self.assertIn("standard input", refused("model", "validate"))
        self.assertIn("must be one of", refused("model", "validate", "--file", "m.fga", "--format", "yaml"))
        self.assertIn("needs a value", refused("model", "validate", "--file"))
        self.assertIn("takes no value", refused("model", "test", "--tests", "t.yaml", "--verbose=1"))

    def test_environment_keeps_only_the_short_list(self):
        os.environ["FGA_API_TOKEN"] = "x"
        os.environ["FGA_API_URL"] = "http://example.invalid"
        try:
            environment = wrapper.build_environment()
        finally:
            del os.environ["FGA_API_TOKEN"], os.environ["FGA_API_URL"]
        self.assertFalse([key for key in environment if key.startswith("FGA")])
        self.assertTrue(set(environment) <= set(wrapper.KEPT_ENVIRONMENT))

    def test_command_line_refusal_exits_non_zero(self):
        run = subprocess.run(
            [sys.executable, str(HERE / "read-only.py"), "store", "create"], capture_output=True, text=True
        )
        self.assertNotEqual(run.returncode, 0)
        self.assertIn("allowed commands", run.stderr)


if __name__ == "__main__":
    unittest.main()
