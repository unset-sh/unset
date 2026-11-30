#!/usr/bin/env python3
"""Install the pinned Impeccable engine binary into .agents/tools/.runtime/impeccable/.

    python3 .agents/tools/impeccable/install.py

The vendored skill pins one engine version (its VERSION file) and records the SHA-256 of every platform
binary in engine-checksums.txt. This downloads only that version, from the project's GitHub release, and
writes the file only when its SHA-256 matches the recorded digest. Anything else is refused and nothing is
written: an unknown platform, a version or platform with no recorded digest, a download over the size limit,
or a digest that differs. The standard library is enough; there is no other network access.
"""

import hashlib
import os
from pathlib import Path
import platform
import sys
import tempfile
import urllib.request

ROOT = Path(__file__).resolve().parents[3]
SKILL = ROOT / ".agents/vendor/pbakaus--impeccable/plugin/skills/impeccable/scripts"
RELEASE = "https://github.com/pbakaus/impeccable/releases/download/engine-v{version}/{asset}"
LIMIT = 100 * 1024 * 1024
SYSTEMS = {"Darwin": "darwin", "Linux": "linux"}
MACHINES = {"arm64": "arm64", "aarch64": "arm64", "x86_64": "x64", "amd64": "x64"}


class Refused(Exception):
    pass


def asset_name(system, machine):
    if system not in SYSTEMS or machine.lower() not in MACHINES:
        raise Refused("unsupported platform: " + system + " " + machine)
    return "impeccable-" + SYSTEMS[system] + "-" + MACHINES[machine.lower()]


def recorded_digest(checksums, version, asset):
    for line in checksums.splitlines():
        parts = line.split()
        if len(parts) == 3 and parts[0] == version and parts[1] == asset and not line.startswith("#"):
            return parts[2]
    raise Refused("no digest is recorded for " + asset + " " + version)


def download(url):
    request = urllib.request.Request(url, headers={"User-Agent": "unset-agent-tools"})
    with urllib.request.urlopen(request, timeout=120) as response:
        data = response.read(LIMIT + 1)
    return data


def install(version, checksums, system, machine, fetch=download, runtime=None):
    asset = asset_name(system, machine)
    digest = recorded_digest(checksums, version, asset)
    data = fetch(RELEASE.format(version=version, asset=asset))
    if len(data) > LIMIT:
        raise Refused("the download is larger than " + str(LIMIT) + " bytes")
    actual = hashlib.sha256(data).hexdigest()
    if actual != digest:
        raise Refused("SHA-256 mismatch for " + asset + ": got " + actual + ", expected " + digest)
    folder = (runtime or ROOT / ".agents/tools/.runtime/impeccable") / "bin" / version
    folder.mkdir(parents=True, exist_ok=True)
    handle, temporary = tempfile.mkstemp(dir=folder)
    with os.fdopen(handle, "wb") as out:
        out.write(data)
    os.chmod(temporary, 0o755)
    target = folder / "impeccable"
    os.replace(temporary, target)
    return target


def main():
    version = (SKILL / "VERSION").read_text().split()[0]
    checksums = (SKILL / "engine-checksums.txt").read_text()
    try:
        target = install(version, checksums, platform.system(), platform.machine())
    except Refused as refusal:
        sys.exit("impeccable install refused: " + str(refusal))
    print("installed " + str(target.relative_to(ROOT)) + " (SHA-256 verified)")


if __name__ == "__main__":
    main()
