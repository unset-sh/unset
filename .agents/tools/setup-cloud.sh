#!/bin/sh
# Install the default agent tools (Serena research and Graphify) on Linux, for cloud sessions.
# Uses the exact pins in serena/requirements.lock, graphify/requirements.lock and
# serena-node/package-lock.json. Those locks were resolved on macOS arm64, so the macOS-only
# pyobjc packages are left out. Safe to run again. Needs uv, npm and git on PATH.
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
