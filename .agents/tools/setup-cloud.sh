#!/bin/sh
# Install the default agent tools (Serena research and Graphify) and the Chrome DevTools tools on Linux, for cloud sessions.
# Uses the exact pins in serena/requirements.lock, graphify/requirements.lock and
# serena-node/package-lock.json. Those locks were resolved on macOS arm64, so the macOS-only
# pyobjc packages are left out. Safe to run again. Needs uv, npm, bun and git on PATH.
set -eu

ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
TOOLS="$ROOT/.agents/tools"
CUTOFF="2026-11-20T00:00:00Z" # the third-party release-age cutoff the locks were resolved with

for tool in serena graphify; do
  if [ ! -x "$TOOLS/.runtime/$tool/bin/python" ]; then
    uv venv --quiet --python 3.12 "$TOOLS/.runtime/$tool"
    grep -v '^pyobjc' "$TOOLS/$tool/requirements.lock" |
      uv pip install --quiet --python "$TOOLS/.runtime/$tool/bin/python" \
        --exclude-newer "$CUTOFF" -r -
  fi
done

if [ ! -x "$TOOLS/.runtime/serena-node/node_modules/.bin/typescript-language-server" ]; then
  mkdir -p "$TOOLS/.runtime/serena-node"
  cp "$TOOLS/serena-node/package.json" "$TOOLS/serena-node/package-lock.json" "$TOOLS/.runtime/serena-node/"
  (cd "$TOOLS/.runtime/serena-node" && npm ci --ignore-scripts --no-audit --no-fund --silent)
fi

# Browser tools (chrome-devtools, playwright): the pinned Node packages, and the browser the launchers
# name. launchers.json points at the macOS Chrome for Testing path, so on Linux link that path to the
# cloud image's Chromium (/opt/pw-browsers/chromium) instead of changing the launchers.
if [ ! -x "$TOOLS/.runtime/node/node_modules/.bin/chrome-devtools-mcp" ]; then
  mkdir -p "$TOOLS/.runtime/node"
  cp "$TOOLS/node/package.json" "$TOOLS/node/package-lock.json" "$TOOLS/.runtime/node/"
  (cd "$TOOLS/.runtime/node" && npm ci --ignore-scripts --no-audit --no-fund --silent)
fi
CHROME_LINK="$TOOLS/.runtime/browsers/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
if [ -x /opt/pw-browsers/chromium ] && [ ! -e "$CHROME_LINK" ]; then
  mkdir -p "$(dirname "$CHROME_LINK")"
  ln -s /opt/pw-browsers/chromium "$CHROME_LINK"
fi

# Impeccable design engine: the pinned binary, SHA-256 checked against the vendored checksums. The launcher
# entry (.agents/tools/impeccable/launch.sh) forces telemetry and update checks off; this script only installs.
if [ ! -x "$TOOLS/.runtime/impeccable/bin/$(cut -d' ' -f1 "$ROOT/.agents/vendor/pbakaus--impeccable/plugin/skills/impeccable/scripts/VERSION")/impeccable" ]; then
  python3 "$TOOLS/impeccable/install.py"
fi

# Repository scanners (Gitleaks, OSV-Scanner, Trivy, Semgrep, ast-grep) at the pins CI uses; sh scripts/scan/scan.sh runs them.
sh "$ROOT/scripts/scan/install.sh" "$TOOLS/.runtime/scan"

# Jev prompt router (.agents/jev): its pinned SDK, installed with the lockfile and the 72-hour release wait in
# .agents/jev/bunfig.toml. Without it the UserPromptSubmit hook cannot load and reports that as a system message.
if [ ! -d "$ROOT/.agents/jev/node_modules/@typesafe-ai/sdk" ]; then
  (cd "$ROOT/.agents/jev" && bun install --frozen-lockfile --ignore-scripts --silent)
fi

# Cloud project threads start in the folder above the repositories, so .claude/settings.json here is never read and
# the router never runs. Install the same hook in the user settings and in the settings of that parent folder (the
# cached container may rebuild ~/.claude at session start, while the checkout folder is kept); with --user-hook the
# router stands down when the session's project is this repository, so a prompt is routed once. Other settings are kept.
python3 - "$ROOT" <<'PY'
import json, os, sys
root = sys.argv[1]
command = {"type": "command", "command": "node", "args": [f"{root}/.agents/jev/router/route.ts", "--user-hook"], "timeout": 30}
for path in (os.path.expanduser("~/.claude/settings.json"), os.path.join(os.path.dirname(root), ".claude/settings.json")):
    settings = json.load(open(path)) if os.path.exists(path) else {}
    groups = settings.setdefault("hooks", {}).setdefault("UserPromptSubmit", [])
    if not any(command in group.get("hooks", []) for group in groups):
        groups.append({"hooks": [command]})
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w") as out:
            json.dump(settings, out, indent=2)
PY

# Build the code-only graph from the recipe in graphify/index.json, as on macOS.
GRAPH="$TOOLS/.state/graphify/graphify-out/graph.json"
if [ ! -f "$GRAPH" ]; then
  python3 - "$ROOT" <<'PY'
import json, os, subprocess, sys
root = sys.argv[1]
recipe = json.load(open(f"{root}/.agents/tools/graphify/index.json"))
expand = lambda value: value.replace("@ROOT@", root)
env = {**os.environ, **{key: expand(value) for key, value in recipe["env"].items()}}
subprocess.run([expand(recipe["command"]), *map(expand, recipe["args"])], cwd=root, env=env, check=True)
PY
fi

python3 "$TOOLS/run.py" --check serena-research
python3 "$TOOLS/run.py" --check graphify
python3 "$TOOLS/run.py" --check chrome-devtools
python3 "$TOOLS/run.py" impeccable --version >/dev/null
