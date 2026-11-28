#!/usr/bin/env python3
"""Run the official MCP with one local profile, isolated from host profiles."""

import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys


HERE = Path(__file__).resolve().parent
TOOLS = HERE.parent
STATE = TOOLS / ".state/postgres"
CREDENTIALS = STATE / "mcp-credentials.json"


def fail(message):
    raise SystemExit(message)


def main():
    if sys.argv[1:] not in ([], ["--check"]):
        fail("Usage: python3 .agents/tools/postgres/run.py [--check]")
    check = bool(sys.argv[1:])
    target = json.loads((HERE / "target.json").read_text())
    for path, mode in ((STATE, 0o700), (CREDENTIALS, 0o600)):
        if path.is_symlink() or not path.exists():
            fail("The private local PostgreSQL state is missing or is a symlink.")
        metadata = path.stat()
        if metadata.st_uid != os.getuid() or stat.S_IMODE(metadata.st_mode) != mode:
            fail("Local PostgreSQL state ownership or permissions need review.")
    environment = {
        key: os.environ[key]
        for key in ("PATH", "HOME", "TMPDIR", "LANG", "LC_ALL")
        if key in os.environ
    }
    environment["PATH"] = environment.get("PATH", "") + ":/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
    docker = shutil.which("docker", path=environment["PATH"])
    if not docker:
        fail("Docker is required for isolated local PostgreSQL MCP access.")
    expected = target["container_id_at_verification"]
    template = "{{.Id}}|{{.Name}}|{{index .Config.Labels \"com.docker.compose.project\"}}|{{index .Config.Labels \"com.docker.compose.service\"}}|{{.State.Running}}"
    inspected = subprocess.run(
        [docker, "inspect", "--format", template, expected],
        env=environment, text=True, capture_output=True,
    )
    wanted = "|".join((expected, "/" + target["container"], target["compose_project"], target["compose_service"], "true"))
    if inspected.returncode or inspected.stdout.strip() != wanted:
        fail("The verified local PostgreSQL container changed or stopped. Review the target before reconnecting.")
    image = target["runtime_image_id"]
    installed = subprocess.run(
        [docker, "image", "inspect", "--format", "{{.Id}}", image],
        env=environment, text=True, capture_output=True,
    )
    if installed.returncode or installed.stdout.strip() != image:
        fail("The pinned PostgreSQL MCP container image is missing. See .agents/tools/postgres/README.md.")
    if check:
        print("PostgreSQL: private state permissions, exact local target and pinned runtime image verified; no database connection attempted.")
        return
    secret = json.loads(CREDENTIALS.read_text())
    required = {"host": "127.0.0.1", "port": 5432, "database": target["database"],
                "user": target["role"], "profile": target["profile"], "container": target["container"]}
    if any(secret.get(key) != value for key, value in required.items()):
        fail("Private PostgreSQL profile differs from the reviewed local target.")
    password = secret.get("password")
    if not isinstance(password, str) or not password:
        fail("The private local PostgreSQL credential is missing.")
    quoted_password = password.replace("\\", "\\\\").replace("'", "\\'")
    environment["POSTGRES_MCP_CONNECTION_STRING"] = (
        f"host=127.0.0.1 port=5432 user={target['role']} dbname={target['database']} "
        f"sslmode=disable password='{quoted_password}'"
    )
    arguments = [
        docker, "run", "--rm", "-i", "--read-only", "--network", "container:" + expected,
        "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--pids-limit", "64",
        "--memory", "128m", "--cpus", "1", "--log-driver", "none",
        "--tmpfs", "/tmp:rw,noexec,nosuid,size=8m",
        "--env", "POSTGRES_MCP_CONNECTION_STRING",
        "--env", "POSTGRES_MCP_PROFILE_NAME=" + target["profile"],
        "--env", "POSTGRES_MCP_DISABLE_CWD_ACCESS=1",
        "--env", "POSTGRES_MCP_QUERY_TIMEOUT_MS=30000",
        image, "run", "--no-telemetry", "--log-level", "warning",
    ]
    # Password travels through the child environment, never argv or stdout.
    # Docker stores container environment metadata until this --rm process ends.
    os.execve(docker, arguments, environment)


if __name__ == "__main__":
    main()
