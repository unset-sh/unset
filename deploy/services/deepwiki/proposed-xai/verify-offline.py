"""Check the inactive proposal without contacting a model or reading real keys."""

import json
from pathlib import Path
import runpy
import sys
import tempfile


def check_files() -> None:
    base = Path(__file__).parent
    loader = runpy.run_path(str(base / "start.py"))
    environment = {
        "DEEPWIKI_XAI_APPROVED": "yes",
        "OPENROUTER_BASE_URL": "https://api.x.ai/v1",
        "DEEPWIKI_EMBEDDER_TYPE": "ollama",
    }
    with tempfile.TemporaryDirectory(prefix="deepwiki-xai-offline-") as directory:
        key_file = Path(directory) / "synthetic-key"
        key_file.write_text("public-synthetic-key-not-valid-for-any-service\n")
        key_file.chmod(0o600)
        result = loader["launch_environment"](environment, key_file)
        assert result["OPENROUTER_API_KEY"].startswith("public-synthetic-")
        assert "OPENROUTER_API_KEY" not in environment
        for override in [
            {"DEEPWIKI_XAI_APPROVED": "no"},
            {"OPENROUTER_BASE_URL": "https://example.invalid/v1"},
            {"DEEPWIKI_EMBEDDER_TYPE": "openai"},
        ]:
            try:
                loader["launch_environment"]({**environment, **override}, key_file)
            except ValueError:
                pass
            else:
                raise AssertionError("startup guard did not reject invalid configuration")
        for contents, mode in [("", 0o600), ("public-synthetic-key\nsecond-line", 0o600), ("public-synthetic-key", 0o644)]:
            key_file.write_text(contents)
            key_file.chmod(mode)
            try:
                loader["read_key"](key_file)
            except ValueError:
                pass
            else:
                raise AssertionError("key-file guard did not reject invalid input")
        key_file.unlink()
        try:
            loader["read_key"](key_file)
        except OSError:
            pass
        else:
            raise AssertionError("missing key was accepted")
    catalog = json.loads((base / "generator.json").read_text())
    assert catalog["default_provider"] == "ollama"
    assert set(catalog["providers"]) == {"ollama", "openrouter"}
    assert catalog["providers"]["openrouter"]["default_model"] == "grok-4.7"
    logs = json.loads((base / "log_cfg.json").read_text())
    client_log = logs["loggers"]["deepwiki.api.clients.openrouter"]
    assert client_log["handlers"] == ["discard"] and client_log["propagate"] is False
    print(json.dumps({"proposal_file_checks": "passed", "model_requests": 0, "real_keys_read": 0}))


def check_installed_adapter() -> None:
    # Run only in the existing image, with a cleared process environment. All
    # connections are denied and the adapter's HTTP session is replaced in memory.
    import asyncio
    import logging
    import os
    import socket

    def no_network(*args, **kwargs):
        raise AssertionError("network is prohibited in the offline check")

    socket.socket.connect = no_network
    socket.socket.connect_ex = no_network
    socket.create_connection = no_network
    socket.getaddrinfo = no_network
    logging.disable(logging.CRITICAL)
    os.environ["OPENROUTER_API_KEY"] = "public-synthetic-key-not-valid-for-any-service"
    os.environ["OPENROUTER_BASE_URL"] = "https://api.x.ai/v1"
    os.environ["DEEPWIKI_EMBEDDER_TYPE"] = "ollama"
    os.environ["TIKTOKEN_CACHE_DIR"] = "/opt/tiktoken_cache"

    import aiohttp
    from api.chat._stream import OpenRouterChatStreamer
    from api.config import get_embedder_type

    calls = []

    class Response:
        status = 200

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def json(self):
            return {"choices": [{"message": {"content": "synthetic answer"}}]}

    class Session(Response):
        def post(self, url, *, headers, json, timeout):
            assert url == "https://api.x.ai/v1/chat/completions"
            assert headers["Authorization"] == "Bearer " + os.environ["OPENROUTER_API_KEY"]
            assert json["model"] == "grok-4.7" and json["stream"] is False
            assert timeout == 900
            calls.append(url)
            return Response()

    aiohttp.ClientSession = Session

    async def check():
        streamer = OpenRouterChatStreamer(model="grok-4.7", model_config={"temperature": 0.7})
        result = [part async for part in streamer.respond_stream("Synthetic compatibility check")]
        assert result == ["synthetic answer"] and len(calls) == 1
        assert get_embedder_type() == "ollama"

    asyncio.run(check())
    print(json.dumps({"installed_adapter_mock": "passed", "outbound_requests": 0, "embedding_provider": "ollama"}))


if __name__ == "__main__":
    if sys.argv[1:] == ["--adapter"]:
        check_installed_adapter()
    elif not sys.argv[1:]:
        check_files()
    else:
        raise SystemExit("Usage: verify-offline.py [--adapter]")
