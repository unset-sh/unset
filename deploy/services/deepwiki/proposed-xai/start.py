"""Inactive deployment entrypoint; read the owner-provided key only at activation."""

import os
from pathlib import Path
import stat
import sys

KEY_FILE = Path("/run/secrets/deepwiki_xai_api_key")
BASE_URL = "https://api.x.ai/v1"


def read_key(path: Path) -> str:
    metadata = path.stat()
    if not stat.S_ISREG(metadata.st_mode) or metadata.st_mode & 0o077:
        raise ValueError("key file must be a private regular file")
    if metadata.st_size < 20 or metadata.st_size > 4096:
        raise ValueError("invalid key file size")
    key = path.read_text(encoding="ascii").rstrip("\r\n")
    if not key or any(ord(c) < 33 or ord(c) > 126 for c in key):
        raise ValueError("invalid key format")
    return key


def launch_environment(environment: dict[str, str], key_path: Path) -> dict[str, str]:
    if environment.get("DEEPWIKI_XAI_APPROVED") != "yes":
        raise ValueError("activation is not approved")
    if environment.get("OPENROUTER_BASE_URL") != BASE_URL:
        raise ValueError("unexpected inference origin")
    if environment.get("DEEPWIKI_EMBEDDER_TYPE") != "ollama":
        raise ValueError("local embeddings must remain selected")
    result = dict(environment)
    result["OPENROUTER_API_KEY"] = read_key(key_path)
    return result


def main() -> None:
    try:
        # The upstream start script imports this file as shell environment if present.
        # Reject it so it cannot replace the approved inference origin or credentials.
        if Path("/app/.env").exists():
            raise ValueError("unexpected application environment file")
        environment = launch_environment(dict(os.environ), KEY_FILE)
    except (OSError, ValueError, UnicodeError):
        print("DeepWiki xAI startup refused: verify approval and private key configuration.", file=sys.stderr)
        raise SystemExit(78) from None
    os.execve("/app/start.sh", ["/app/start.sh"], environment)


if __name__ == "__main__":
    main()
