#!/bin/sh
# Run the vendored Impeccable launcher against the pinned, verified engine and nothing else.
# Fails closed when the engine is not installed (python3 .agents/tools/impeccable/install.py), so the
# launcher's own fallbacks never run: no download, no ~/.impeccable/bin/impeccable, no `impeccable` on PATH.
# Telemetry, the update check and the staleness check are off here, whatever the caller's environment.
set -eu
root=$(cd "$(dirname "$0")/../../.." && pwd)
scripts="$root/.agents/vendor/pbakaus--impeccable/plugin/skills/impeccable/scripts"
read -r version _ < "$scripts/VERSION"
home="$root/.agents/tools/.runtime/impeccable"
bin="$home/bin/$version/impeccable"
if [ ! -x "$bin" ]; then
  echo "impeccable: the pinned engine $version is not installed; run: python3 .agents/tools/impeccable/install.py" >&2
  exit 1
fi
export IMPECCABLE_BIN="$bin" IMPECCABLE_HOME="$home"
export DO_NOT_TRACK=1 IMPECCABLE_NO_TELEMETRY=1 IMPECCABLE_NO_UPDATE_CHECK=1 IMPECCABLE_NO_STALENESS_CHECK=1
exec "$scripts/impeccable" "$@"
