#!/usr/bin/env python3
"""Flatten staging for Coolify, or check that its checked-in copy is equivalent."""

import argparse
import json
from pathlib import Path
import subprocess
import sys


DIRECTORY = Path(__file__).resolve().parent
ROOT = DIRECTORY.parents[2]
SOURCE = DIRECTORY / "compose.yaml"
TARGET = DIRECTORY / "compose.coolify.yaml"
HEADER = """# Generated from compose.yaml by generate-coolify.py; edit the source, then regenerate.
# Coolify: Raw deployment, base directory /, preserve the repository for bind mounts.
# Compose location /deploy/environments/staging/compose.coolify.yaml.
# Explicit resource names retain the existing staging database and private networks.
"""


def render(path, output_format: str, document=None) -> str:
    # Do not load a local .env, resolve env files, interpolate values, or embed host paths.
    return subprocess.run(
        [
            "docker", "compose", "--env-file", "/dev/null",
            "--project-name", "unset-staging", "--profile", "bootstrap",
            "--file", str(path), "config", "--no-interpolate",
            "--no-env-resolution", "--no-path-resolution", "--format", output_format,
        ],
        cwd=DIRECTORY,
        check=True,
        capture_output=True,
        text=True,
        input=None if document is None else json.dumps(document),
    ).stdout


def expected_model() -> dict:
    model = json.loads(render(SOURCE, "json"))

    def rebase(path: str) -> str:
        if path.startswith("/") or "$" in path:
            return path
        return "./" + str((DIRECTORY / path).resolve().relative_to(ROOT))

    # Coolify copies the repository and writes docker-compose.yaml at its root.
    for service in model["services"].values():
        # Merging an override can turn `environment` into a KEY=value list; keep the mapping the file always had.
        if isinstance(service.get("environment"), list):
            service["environment"] = dict(
                item.partition("=")[::2] if "=" in item else (item, None) for item in service["environment"]
            )
        for volume in service.get("volumes", []):
            if volume["type"] == "bind":
                volume["source"] = rebase(volume["source"])
                # Coolify makes a missing bind source a directory before it copies the repository, which then
                # cannot place a file there; with create_host_path false it leaves a file's path to the copy.
                if (ROOT / volume["source"]).is_file():
                    volume.setdefault("bind", {})["create_host_path"] = False
    for section in ("secrets", "configs"):
        for resource in model.get(section, {}).values():
            if "file" in resource:
                resource["file"] = rebase(resource["file"])
    return model


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Check semantic parity without writing files")
    args = parser.parse_args()
    expected = expected_model()
    if args.check:
        if not TARGET.exists() or expected != json.loads(render(TARGET, "json")):
            print("compose.coolify.yaml is stale; run python3 deploy/environments/staging/generate-coolify.py", file=sys.stderr)
            return 1
        print("Coolify Compose matches staging (including bootstrap profiles).")
    else:
        TARGET.write_text(HEADER + render("-", "yaml", expected))
        # Compose's YAML serializer does not follow the repository's formatting rules.
        subprocess.run(["bun", "fmt", str(TARGET)], cwd=ROOT, check=True, capture_output=True, text=True)
        print("Generated deploy/environments/staging/compose.coolify.yaml")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except subprocess.CalledProcessError as error:
        # Validation errors must fail, without printing a resolved configuration.
        print(error.stderr, file=sys.stderr, end="")
        sys.exit(error.returncode)
