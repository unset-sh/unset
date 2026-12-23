#!/bin/sh
# Run every repository scanner; any finding fails. Uses the tools that install.sh put in SCAN_TOOLS
# (default .agents/tools/.runtime/scan). Each tool prints its version first.
set -eu

ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
cd "$ROOT"
BIN="$(cd "${SCAN_TOOLS:-$ROOT/.agents/tools/.runtime/scan}/bin" && pwd)"
HERE=scripts/scan
export SEMGREP_ENABLE_VERSION_CHECK=0 SEMGREP_SEND_METRICS=off
failed=""

step() {
  name="$1"
  shift
  echo "== $name: $("$BIN/$name" --version 2>/dev/null | head -n 1)"
  "$BIN/$name" "$@" || failed="$failed $name"
}

step gitleaks git --redact --no-banner --verbose --log-opts=HEAD --gitleaks-ignore-path "$HERE/.gitleaksignore" .

set --
for lockfile in $(git ls-files '*bun.lock' '*package-lock.json' '*requirements*.lock' '*requirements*.txt'); do
  case "$lockfile" in *requirements*.lock) lockfile="requirements.txt:$lockfile" ;; esac
  set -- "$@" --lockfile "$lockfile"
done
export OSV_SCANNER_LOCAL_DB_CACHE_DIRECTORY="$BIN/../osv-db"
step osv-scanner scan source --config "$HERE/osv-scanner.toml" --offline-vulnerabilities --download-offline-databases --no-resolve "$@"

step trivy fs --quiet --skip-version-check --skip-check-update --scanners misconfig --exit-code 1 \
  --skip-dirs .agents/vendor --skip-dirs .agents/tools/.runtime --ignorefile "$HERE/trivyignore.yaml" \
  --config-data "$HERE/trivy-data" .

step semgrep scan --config "$HERE/semgrep" --error --metrics=off --quiet

step ast-grep scan -c "$HERE/sgconfig.yml"
step ast-grep test -c "$HERE/sgconfig.yml" --skip-snapshot-tests

if [ -n "$failed" ]; then
  echo "findings or errors from:$failed" >&2
  exit 1
fi
