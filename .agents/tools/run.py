#!/usr/bin/env python3
"""Launch a pinned repository tool without loading dotenv files or login shells."""

import json
import os
from pathlib import Path
import re
import shutil
import stat
import sys


ROOT = Path(__file__).resolve().parents[2]
TOOLS = ROOT / ".agents/tools"


def fail(message):
    raise SystemExit(message)


def expand(value, environment):
    value = value.replace("@ROOT@", str(ROOT))
    return re.sub(r"\$\{([A-Z_][A-Z_0-9]*)\}", lambda match: environment[match[1]], value)


def load_credentials(spec):
    """Read only the named tool's owner-private credential file, without logging values."""
    configured = spec.get("credential_file")
    if not configured:
        return {}
    path = Path(configured.replace("@ROOT@", str(ROOT)))
    state_path = TOOLS / ".state"
    if state_path.is_symlink():
        fail("Repository tool state must not be a symbolic link.")
    state = state_path.resolve()
    if state not in path.resolve().parents or path.is_symlink():
        fail("Credential file must be a regular file inside repository tool state.")
    try:
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW)) as stream:
            details = os.fstat(stream.fileno())
            if not stat.S_ISREG(details.st_mode) or details.st_uid != os.getuid() or details.st_mode & 0o077:
                fail("Credential file must be owned by this user and readable only by its owner.")
            values = json.load(stream)
    except (OSError, ValueError):
        fail("Tool credentials are missing or invalid; follow its provisioning instructions.")
    allowed = set(spec.get("requires_env", []))
    if not isinstance(values, dict) or set(values) != allowed:
        fail("Credential file does not contain exactly this tool's required variables.")
    if any(not isinstance(value, str) or not value for value in values.values()):
        fail("Credential file contains an empty or invalid value.")
    return values


def prepare_serena(name):
    """Materialize known config only; source files and credentials are untouched."""
    state_name = "serena" if name == "serena-research" else "serena-refactor"
    state = TOOLS / ".state" / state_name
    sources = (
        ("serena-config.yml", "project-proposal.yml")
        if name == "serena-research"
        else ("refactor-config.yml", "refactor-project.yml")
    )
    for source, target in zip(sources, ("serena_config.yml", "project/project.yml")):
        destination = state / target
        destination.parent.mkdir(parents=True, exist_ok=True)
        contents = (TOOLS / "serena" / source).read_text()
        destination.write_text(contents.replace("@ROOT@", str(ROOT)))
    link = state / "language_servers/static/TypeScriptLanguageServer/ts-lsp-6.0.3-6.1.0"
    expected = TOOLS / ".runtime/serena-node"
    link.parent.mkdir(parents=True, exist_ok=True)
    if link.is_symlink():
        if link.resolve() != expected.resolve():
            fail("Serena language-server link differs from the pinned setup; review it first.")
    elif link.exists():
        fail("Serena language-server path is not the expected managed link.")
    else:
        link.symlink_to(os.path.relpath(expected, link.parent), target_is_directory=True)


def main():
    catalog = json.loads((TOOLS / "launchers.json").read_text())
    entries = {**catalog["servers"], **catalog["cli"]}
    arguments = sys.argv[1:]
    check = bool(arguments and arguments[0] == "--check")
    if check:
        arguments.pop(0)
    if not arguments or arguments[0] not in entries:
        fail("Usage: python3 .agents/tools/run.py [--check] NAME [CLI arguments]\nNames: " + ", ".join(entries))
    name, *extra = arguments
    spec = entries[name]
    if "url" in spec:
        fail("This is a native HTTP MCP; use the client configuration.")
    if extra and name in catalog["servers"]:
        fail("MCP arguments are fixed in launchers.json; use the separate CLI entrypoint.")
    if spec.get("blocked"):
        fail(spec["blocked"])
    credentials = load_credentials(spec)
    missing = [key for key in spec.get("requires_env", []) if not credentials.get(key) and not os.environ.get(key)]
    if missing:
        fail("User configuration needed (do not paste secrets into chat): " + ", ".join(missing))
    keys = ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "SYSTEMROOT"]
    keys += spec.get("requires_env", []) + spec.get("forward_env", [])
    environment = {key: os.environ[key] for key in keys if key in os.environ}
    environment.update(credentials)
    environment["PATH"] = environment.get("PATH", "") + ":/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
    environment.update({
        "DO_NOT_TRACK": "1",
        "OTEL_SDK_DISABLED": "true",
        "OPENSPEC_TELEMETRY": "0",
        "VERCEL_TELEMETRY_DISABLED": "1",
        "PLAYWRIGHT_BROWSERS_PATH": str(TOOLS / ".runtime/browsers"),
    })
    environment.update({key: expand(value, environment) for key, value in spec.get("env", {}).items()})
    command = expand(spec["command"], environment)
    executable = shutil.which(command, path=environment["PATH"])
    if not executable:
        fail("Pinned runtime is missing; see .agents/tools/README.md: " + name)
    if check:
        print(name + ": executable and required environment available (no connection attempted)")
        return
    if name.startswith("serena-"):
        prepare_serena(name)
    (TOOLS / ".state").mkdir(exist_ok=True)
    os.chdir(expand(spec.get("cwd", "@ROOT@"), environment))
    args = [expand(value, environment) for value in spec.get("args", [])]
    os.execve(executable, [executable, *args, *extra], environment)


if __name__ == "__main__":
    main()
