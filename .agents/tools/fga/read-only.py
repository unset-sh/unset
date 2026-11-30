#!/usr/bin/env python3
"""Run the pinned `fga` CLI for offline model work only: validate, transform and test.

    python3 .agents/tools/fga/read-only.py model validate --file packages/access/model/fga.mod
    python3 .agents/tools/fga/read-only.py model test --tests packages/access/tests.fga.yaml

Nothing here can reach an OpenFGA server or change a store. The command must be one of the three above,
every flag must be on the list below, every path must stay inside this repository, the environment is
rebuilt from a short list, and the CLI reads no configuration file. Anything else is refused.
Flags checked against https://github.com/openfga/cli/blob/main/README.md (unversioned `main`); the
installed CLI version has not been checked.
"""

import os
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[3]
FGA = ROOT / ".agents/tools/.runtime/fga/fga"
# Each command lists its flags. `path` flags take a file or glob inside the repository; `choice` flags take
# one of the listed words; `switch` flags take no value.
COMMANDS = {
    ("model", "validate"): {"--file": "path", "--format": ("fga", "json", "modular")},
    ("model", "transform"): {
        "--file": "path",
        "--input-format": ("fga", "json", "modular"),
        "--output-format": ("fga", "json"),
    },
    ("model", "test"): {"--tests": "path", "--verbose": "switch"},
}
KEPT_ENVIRONMENT = ("PATH", "HOME", "TMPDIR", "LANG", "LC_ALL")


def fail(message):
    raise SystemExit("fga read-only: " + message)


def inside_repository(value):
    if not value or value.startswith("-") or "\0" in value:
        fail("a path value is empty or looks like a flag: " + repr(value))
    # A glob may only vary below the repository, so check the part before the first wildcard.
    fixed = value
    for mark in "*?[{":
        fixed = fixed.split(mark, 1)[0]
    candidate = Path(fixed) if Path(fixed).is_absolute() else ROOT / fixed
    resolved = candidate.resolve()
    if resolved != ROOT and ROOT not in resolved.parents:
        fail("path leaves the repository: " + value)
    if ".." in Path(value).parts:
        fail("path contains '..': " + value)


def build_arguments(arguments):
    """Return the CLI arguments to run, or exit with the reason for the refusal."""
    if len(arguments) < 2 or tuple(arguments[:2]) not in COMMANDS:
        fail("allowed commands: " + ", ".join(" ".join(key) for key in COMMANDS))
    flags = COMMANDS[tuple(arguments[:2])]
    rest = arguments[2:]
    checked = []
    index = 0
    while index < len(rest):
        item = rest[index]
        name, equals, inline = item.partition("=")
        if name not in flags:
            fail("flag not allowed: " + name)
        kind = flags[name]
        if kind == "switch":
            if equals:
                fail(name + " takes no value")
            checked.append(name)
            index += 1
            continue
        if equals:
            value = inline
            index += 1
        elif index + 1 < len(rest):
            value = rest[index + 1]
            index += 2
        else:
            fail(name + " needs a value")
        if kind == "path":
            inside_repository(value)
        elif value not in kind:
            fail(name + " must be one of: " + ", ".join(kind))
        checked.append(name + "=" + value)
    if not any(flag.startswith(("--file", "--tests")) for flag in checked):
        fail("pass --file (validate, transform) or --tests (test); standard input is not accepted")
    # `--config /dev/null` stops the CLI from loading a config file that could name a server or token.
    return [*arguments[:2], *checked, "--config", "/dev/null"]


def build_environment():
    environment = {key: os.environ[key] for key in KEPT_ENVIRONMENT if key in os.environ}
    environment["PATH"] = environment.get("PATH", "") + ":/usr/local/bin:/usr/bin:/bin"
    return environment


def main():
    arguments = build_arguments(sys.argv[1:])
    if not FGA.is_file() or not os.access(FGA, os.X_OK):
        fail("pinned runtime is missing; see .agents/tools/README.md: fga")
    os.chdir(ROOT)
    os.execve(str(FGA), [str(FGA), *arguments], build_environment())


if __name__ == "__main__":
    main()
