#!/usr/bin/env python3
"""Launch a pinned repository tool without loading dotenv files or login shells."""

import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import sys
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parents[2]
TOOLS = ROOT / ".agents/tools"
# Human approval covers this launcher, the catalog, and first-party programs it starts.
APPROVAL_FILES = (
    "run.py",
    "launchers.json",
    "postgres/run.py",
    "langfuse/project-mcp.mjs",
)
APPROVAL_REFRESH = "python3 .agents/tools/run.py --approve"


def fail(message):
    raise SystemExit(message)


def approval_path():
    return Path.home() / ".config" / "unset-agent" / "launcher.sha256"


def launcher_digest():
    digest = hashlib.sha256()
    for relative in APPROVAL_FILES:
        data = (TOOLS / relative).read_bytes()
        digest.update(relative.encode())
        digest.update(b"\0")
        digest.update(len(data).to_bytes(8, "big"))
        digest.update(data)
    return digest.hexdigest()


def refuse_approval():
    fail(
        "Launcher approval does not match run.py, launchers.json, and the first-party adapters. "
        "A human can refresh it with: " + APPROVAL_REFRESH
    )


def write_approval():
    path = approval_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC
    if hasattr(os, "O_NOFOLLOW"):
        flags |= os.O_NOFOLLOW
    try:
        descriptor = os.open(path, flags, 0o600)
    except OSError:
        fail("Could not write ~/.config/unset-agent/launcher.sha256.")
    try:
        os.fchmod(descriptor, 0o600)
        with os.fdopen(descriptor, "w") as stream:
            stream.write(launcher_digest() + "\n")
    except OSError:
        fail("Could not write ~/.config/unset-agent/launcher.sha256.")


def require_approval():
    """Refuse a present hash that does not match. A missing file still starts."""
    path = approval_path()
    if not path.is_symlink() and not path.exists():
        return
    if path.is_symlink():
        refuse_approval()
    try:
        recorded = path.read_text().strip()
    except (OSError, UnicodeError):
        refuse_approval()
    if recorded != launcher_digest():
        refuse_approval()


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


def check_arguments(name, spec, extra):
    """Fail closed: a CLI takes extra arguments only as its `allow` policy in launchers.json permits.

    `"allow": "any"` passes everything through and is a reviewed choice per tool. A list of rules allows one
    command each: `args` is the exact command prefix, `flags` maps each permitted flag to `switch`, `value`
    or `path`, and `positional` (`path`) permits bare arguments. A missing key or an empty list refuses.
    Values must not look like flags or URLs; paths must stay inside this repository.
    """
    if not extra:
        return
    policy = spec.get("allow")
    if policy == "any":
        return
    if isinstance(policy, dict):
        problem = exception_problem(policy.get("except", {}), extra)
        if problem:
            fail(name + ": " + problem)
        return
    if not isinstance(policy, list) or not policy:
        fail(name + " takes no extra arguments through the launcher; see .agents/tools/README.md (Argument policy).")
    for rule in policy:
        prefix = rule.get("args", [])
        if extra[: len(prefix)] != prefix:
            continue
        if refusal(rule, extra[len(prefix) :]) is None:
            return
        fail(refusal(rule, extra[len(prefix) :]) + " (" + name + " " + " ".join(prefix) + ")")
    fail(name + ": command not allowed; allowed: " + "; ".join(" ".join(rule.get("args", [])) or "(none)" for rule in policy))


URL = re.compile(r"[A-Za-z][A-Za-z0-9+.-]*://[^\s'\"`)]*")
LOCAL_HOSTS = ("localhost", "127.0.0.1", "::1")


def exception_problem(exceptions, extra):
    """For a pass-through CLI: refuse listed commands and flags, and every URL that is not local.

    The URL check reads every argument, code strings included, but cannot see what a script builds at
    run time; it stops casual remote fetches, it is not a sandbox.
    """
    flags = set(exceptions.get("flags", []))
    commands = [command.split() for command in exceptions.get("commands", [])]
    words = [item for item in extra if not item.startswith("-")]
    for command in commands:
        if words[: len(command)] == command:
            return "command not allowed through the launcher: " + " ".join(command)
    for item in extra:
        if item.startswith("-") and item.partition("=")[0] in flags:
            return "flag not allowed through the launcher: " + item.partition("=")[0]
        for url in URL.findall(item):
            host = urlsplit(url).hostname or ""
            if host not in LOCAL_HOSTS and not host.endswith(".localhost"):
                return "only localhost URLs are allowed: " + url
    return None


def refusal(rule, rest):
    """Return why the arguments after the command prefix are refused, or None."""
    flags = rule.get("flags", {})
    index = 0
    while index < len(rest):
        item = rest[index]
        index += 1
        if item.startswith("-"):
            flag, equals, inline = item.partition("=")
            kind = flags.get(flag)
            if kind is None:
                return "flag not allowed: " + flag
            if kind == "switch":
                if equals:
                    return flag + " takes no value"
                continue
            if equals:
                value = inline
            elif index < len(rest):
                value = rest[index]
                index += 1
            else:
                return flag + " needs a value"
            problem = value_problem(value, kind == "path")
        elif rule.get("positional"):
            problem = value_problem(item, rule["positional"] == "path")
        else:
            return "unexpected argument: " + item
        if problem:
            return problem
    return None


def value_problem(value, is_path):
    if not value or value.startswith("-") or "\0" in value or "://" in value:
        return "value is empty, looks like a flag or a URL: " + repr(value)
    if is_path:
        resolved = (ROOT / value).resolve() if not Path(value).is_absolute() else Path(value).resolve()
        if resolved != ROOT and ROOT not in resolved.parents:
            return "path leaves the repository: " + value
    return None


def main():
    arguments = sys.argv[1:]
    if arguments[:1] == ["--approve"]:
        if arguments != ["--approve"]:
            fail("Usage: python3 .agents/tools/run.py --approve")
        write_approval()
        print("Wrote launcher approval for run.py, launchers.json, and the first-party adapters.")
        return
    require_approval()
    catalog = json.loads((TOOLS / "launchers.json").read_text())
    entries = {**catalog["servers"], **catalog["cli"]}
    check = bool(arguments and arguments[0] == "--check")
    if check:
        arguments.pop(0)
    if not arguments or arguments[0] not in entries:
        fail(
            "Usage: python3 .agents/tools/run.py --approve | [--check] NAME [CLI arguments]\nNames: "
            + ", ".join(entries)
        )
    name, *extra = arguments
    spec = entries[name]
    if "url" in spec:
        fail("This is a native HTTP MCP; use the client configuration.")
    if extra and name in catalog["servers"]:
        fail("MCP arguments are fixed in launchers.json; use the separate CLI entrypoint.")
    if spec.get("blocked"):
        fail(spec["blocked"])
    if name in catalog["cli"]:
        check_arguments(name, spec, extra)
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
