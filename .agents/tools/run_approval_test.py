#!/usr/bin/env python3
"""Launcher approval: a matching hash starts, a mismatch refuses, and a missing file starts."""

import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest


RUN = Path(__file__).resolve().parent / "run.py"
MISMATCH = "does not match"


def invoke(home, *args):
    environment = {
        "HOME": str(home),
        "PATH": os.environ.get("PATH", ""),
        "TMPDIR": os.environ.get("TMPDIR", "/tmp"),
        "LANG": os.environ.get("LANG", "C"),
    }
    completed = subprocess.run(
        [sys.executable, str(RUN), *args],
        env=environment,
        capture_output=True,
        text=True,
        check=False,
    )
    return completed.returncode, completed.stdout + completed.stderr


class LauncherApprovalTest(unittest.TestCase):
    def test_matching_hash_reaches_the_tool_check(self):
        with tempfile.TemporaryDirectory() as home:
            code, output = invoke(home, "--approve")
            self.assertEqual(code, 0, output)
            approval = Path(home) / ".config" / "unset-agent" / "launcher.sha256"
            self.assertEqual(stat.S_IMODE(approval.stat().st_mode), 0o600)
            self.assertEqual(len(approval.read_text().strip()), 64)
            code, output = invoke(home, "--check", "graphify")
            self.assertNotIn(MISMATCH, output)
            self.assertTrue(
                "executable and required environment available" in output
                or "Pinned runtime is missing" in output,
                output,
            )

    def test_mismatched_hash_refuses_to_start(self):
        with tempfile.TemporaryDirectory() as home:
            code, output = invoke(home, "--approve")
            self.assertEqual(code, 0, output)
            approval = Path(home) / ".config" / "unset-agent" / "launcher.sha256"
            approval.write_text("0" * 64 + "\n")
            code, output = invoke(home, "--check", "graphify")
            self.assertNotEqual(code, 0)
            self.assertIn(MISMATCH, output)
            self.assertNotIn("executable and required environment available", output)
            self.assertNotIn("Pinned runtime is missing", output)

    def test_absent_file_still_starts(self):
        with tempfile.TemporaryDirectory() as home:
            approval = Path(home) / ".config" / "unset-agent" / "launcher.sha256"
            self.assertFalse(approval.exists())
            code, output = invoke(home, "--check", "graphify")
            self.assertNotIn(MISMATCH, output)
            self.assertNotIn("Could not write", output)
            self.assertTrue(
                "executable and required environment available" in output
                or "Pinned runtime is missing" in output,
                output,
            )
            self.assertFalse(approval.exists())


if __name__ == "__main__":
    unittest.main()
