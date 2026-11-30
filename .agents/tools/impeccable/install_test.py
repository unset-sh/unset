#!/usr/bin/env python3
"""The Impeccable installer writes a binary only when its SHA-256 matches the recorded digest."""

import hashlib
import importlib.util
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("install", Path(__file__).resolve().parent / "install.py")
install = importlib.util.module_from_spec(spec)
spec.loader.exec_module(install)

BINARY = b"engine bytes"
SUM = hashlib.sha256(BINARY).hexdigest()
CHECKSUMS = "# note\n0.1.31 impeccable-linux-x64 " + SUM + "\n0.1.30 impeccable-linux-arm64 " + "0" * 64 + "\n"


class InstallTests(unittest.TestCase):
    def run_install(self, fetch, system="Linux", machine="x86_64", version="0.1.31"):
        with tempfile.TemporaryDirectory() as folder:
            runtime = Path(folder)
            try:
                target = install.install(version, CHECKSUMS, system, machine, fetch, runtime)
            except install.Refused as refusal:
                self.assertEqual(list(runtime.rglob("*")) and [p for p in runtime.rglob("*") if p.is_file()], [])
                return str(refusal)
            self.assertEqual(target.read_bytes(), BINARY)
            self.assertTrue(target.stat().st_mode & 0o100)
            return None

    def test_a_matching_download_is_installed(self):
        self.assertIsNone(self.run_install(lambda url: BINARY))

    def test_the_pinned_release_url_is_used(self):
        seen = []
        self.run_install(lambda url: seen.append(url) or BINARY)
        self.assertEqual(seen, ["https://github.com/pbakaus/impeccable/releases/download/engine-v0.1.31/impeccable-linux-x64"])

    def test_a_different_digest_is_refused_and_nothing_is_written(self):
        self.assertIn("mismatch", self.run_install(lambda url: BINARY + b"x"))

    def test_an_unrecorded_version_or_platform_is_refused_before_any_download(self):
        def never(url):
            raise AssertionError("downloaded " + url)

        self.assertIn("no digest", self.run_install(never, version="0.1.99"))
        self.assertIn("no digest", self.run_install(never, machine="aarch64"))
        self.assertIn("unsupported", self.run_install(never, system="Windows"))
        self.assertIn("unsupported", self.run_install(never, machine="riscv64"))

    def test_an_oversized_download_is_refused(self):
        self.assertIn("larger", self.run_install(lambda url: b"0" * (install.LIMIT + 1)))


if __name__ == "__main__":
    unittest.main()
