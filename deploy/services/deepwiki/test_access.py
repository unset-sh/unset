"""Repository allow-list and authenticating proxy. No daemon and no real secret."""

import asyncio
import os
from pathlib import Path
import tempfile
import unittest
from unittest import mock

import proxy
import repo_policy


def private_password(root):
    directory = root / "proxy"
    directory.mkdir(mode=0o700)
    path = directory / "password"
    path.write_text("synthetic-proxy-password\n")
    path.chmod(0o600)
    return path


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

    def test_cors_origin_is_loopback_only(self):
        with mock.patch.dict(os.environ, {"DEEPWIKI_CORS_ORIGIN": "http://127.0.0.1:13010"}):
            self.assertEqual(repo_policy.loopback_origin(), "http://127.0.0.1:13010")
        for value in ("*", "https://example.com", "http://127.0.0.1:13010/wiki", ""):
            with mock.patch.dict(os.environ, {"DEEPWIKI_CORS_ORIGIN": value}):
                self.assertEqual(repo_policy.loopback_origin(), "")


class ProxyTests(unittest.TestCase):
    def test_proxy_requires_auth_and_replaces_wildcard_cors(self):
        asyncio.run(self._exercise())

    async def _exercise(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            password_path = private_password(root)
            password = proxy.read_password(password_path)
            upstream = await asyncio.start_server(self._upstream, "127.0.0.1", 0)
            upstream_port = upstream.sockets[0].getsockname()[1]
            sessions = set()
            web, api = await proxy.serve(
                password,
                sessions,
                "http://127.0.0.1:13010",
                ("127.0.0.1", 0),
                ("127.0.0.1", 0),
                f"127.0.0.1:{upstream_port}",
                f"127.0.0.1:{upstream_port}",
            )
            web_port = web.sockets[0].getsockname()[1]
            try:
                anonymous = await self._request(web_port, b"GET / HTTP/1.1\r\nHost: localhost\r\n\r\n")
                self.assertIn(b"401", anonymous.split(b"\r\n", 1)[0])
                self.assertNotIn(b"Access-Control-Allow-Origin: *", anonymous)
                form = b"password=synthetic-proxy-password"
                logged_in = await self._request(
                    web_port,
                    b"POST /_deepwiki_login HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: "
                    + str(len(form)).encode()
                    + b"\r\n\r\n"
                    + form,
                )
                self.assertIn(b"303", logged_in.split(b"\r\n", 1)[0])
                cookie = [line for line in logged_in.split(b"\r\n") if line.lower().startswith(b"set-cookie:")][0]
                token = cookie.split(b"=", 1)[1].split(b";", 1)[0]
                page = await self._request(
                    web_port,
                    b"GET / HTTP/1.1\r\nHost: localhost\r\nOrigin: http://127.0.0.1:13010\r\nCookie: deepwiki_session="
                    + token
                    + b"\r\n\r\n",
                )
                self.assertIn(b"200", page.split(b"\r\n", 1)[0])
                self.assertIn(b"Access-Control-Allow-Origin: http://127.0.0.1:13010", page)
                self.assertNotIn(b"Access-Control-Allow-Origin: *", page)
                self.assertIn(b"credentials:\"include\"", page)
                foreign = await self._request(
                    web_port,
                    b"GET / HTTP/1.1\r\nHost: localhost\r\nOrigin: https://evil.example\r\nCookie: deepwiki_session="
                    + token
                    + b"\r\n\r\n",
                )
                self.assertNotIn(b"Access-Control-Allow-Origin:", foreign)
            finally:
                web.close()
                api.close()
                upstream.close()
                await web.wait_closed()
                await api.wait_closed()
                await upstream.wait_closed()

    async def _upstream(self, reader, writer):
        data = b""
        while b"\r\n\r\n" not in data:
            data += await reader.read(4096)
        body = b"<html><head></head><body>wiki</body></html>"
        writer.write(
            b"HTTP/1.0 200 OK\r\nContent-Type: text/html\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: "
            + str(len(body)).encode()
            + b"\r\n\r\n"
            + body
        )
        await writer.drain()
        writer.close()

    async def _request(self, port, payload):
        reader, writer = await asyncio.open_connection("127.0.0.1", port)
        writer.write(payload)
        await writer.drain()
        data = b""
        while True:
            chunk = await reader.read(4096)
            if not chunk:
                break
            data += chunk
        writer.close()
        await writer.wait_closed()
        return data


if __name__ == "__main__":
    unittest.main()
