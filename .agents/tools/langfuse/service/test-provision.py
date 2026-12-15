"""Synthetic-only checks; never call Docker or the real credential generator."""

import argparse
import contextlib
import importlib.util
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch


SPEC = importlib.util.spec_from_file_location("provision", Path(__file__).with_name("provision.py"))
provision = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(provision)


class ProvisionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="langfuse-synthetic-")
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name).resolve() / "new-stack"
        self.args = argparse.Namespace(
            directory=str(self.directory), project="synthetic-langfuse",
            owner_email="synthetic@example.invalid", web_origin="http://127.0.0.1:13000",
            s3_origin="http://127.0.0.1:19090", web_port=13000, s3_port=19090,
        )
        self.counter = 0

    def fake_token(self, length):
        self.counter += 1
        return format(self.counter, "x").zfill(length * 2)

    def prepare(self):
        files = provision.make_files(self.args, self.directory, self.fake_token)
        provision.write_new_files(self.directory, files)
        return files

    def test_synthetic_files_have_consistent_credentials_and_private_parents(self):
        with patch.object(provision.secrets, "token_hex", side_effect=AssertionError("Real generation prohibited")):
            self.prepare()
            provision.check_prepared(self.directory, self.args.project)
        self.assertEqual((self.directory / "secrets").stat().st_mode & 0o777, 0o700)
        self.assertEqual((self.directory / "secrets/app.env").stat().st_mode & 0o777, 0o600)
        self.assertEqual((self.directory / "secrets/redis.conf").stat().st_mode & 0o777, 0o444)

    def test_existing_destination_is_preserved(self):
        self.directory.mkdir()
        marker = self.directory / "keep"
        marker.write_text("existing data")
        with self.assertRaises(FileExistsError):
            provision.write_new_files(self.directory, {})
        self.assertEqual(marker.read_text(), "existing data")

    def test_symlink_destination_is_refused(self):
        self.directory.symlink_to(self.directory.parent, target_is_directory=True)
        with self.assertRaises(provision.Refused):
            provision.validate_options(self.args)

    def test_remote_plain_http_is_refused(self):
        self.args.web_origin = "http://host.example.invalid"
        with self.assertRaises(provision.Refused):
            provision.validate_options(self.args)

    def test_standalone_service_path_accepts_an_external_secret_directory(self):
        with patch.object(provision, "__file__", "/opt/langfuse/provision.py"):
            self.assertEqual(provision.validate_options(self.args), self.directory)

    def test_standalone_service_refuses_secrets_inside_its_directory(self):
        self.args.directory = "/opt/langfuse/secrets"
        with patch.object(provision, "__file__", "/opt/langfuse/provision.py"), self.assertRaises(provision.Refused):
            provision.validate_options(self.args)

    def test_unsafe_clickhouse_password_fails_without_displaying_it(self):
        self.prepare()
        path = self.directory / "secrets/app.env"
        path.write_text("\n".join("CLICKHOUSE_PASSWORD=synthetic&unsafe#value" if line.startswith("CLICKHOUSE_PASSWORD=") else line for line in path.read_text().splitlines()) + "\n")
        with self.assertRaises(provision.Refused) as caught:
            provision.check_prepared(self.directory, self.args.project)
        self.assertNotIn("synthetic&unsafe#value", str(caught.exception))

    def test_mismatched_cache_secret_is_refused(self):
        self.prepare()
        (self.directory / "secrets/redis.env").write_text("REDIS_AUTH=" + "f" * 64 + "\n")
        with self.assertRaises(provision.Refused):
            provision.check_prepared(self.directory, self.args.project)

    def test_modified_redis_configuration_is_refused(self):
        self.prepare()
        path = self.directory / "secrets/redis.conf"
        path.chmod(0o600)
        path.write_text(path.read_text() + "protected-mode no\n")
        with self.assertRaises(provision.Refused):
            provision.check_prepared(self.directory, self.args.project)

    def test_check_command_displays_no_credential_values(self):
        files = self.prepare()
        output = io.StringIO()
        with patch("sys.argv", ["provision.py", "check", "--directory", str(self.directory), "--project", self.args.project]), contextlib.redirect_stdout(output):
            provision.main()
        self.assertIn("check passed", output.getvalue())
        for name in ["secrets/database-password", "secrets/minio-app-secret-key"]:
            self.assertNotIn(files[name][0].strip(), output.getvalue())


if __name__ == "__main__":
    unittest.main()
