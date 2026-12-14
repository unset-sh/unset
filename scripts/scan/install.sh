#!/bin/sh
# Install the pinned repository scanners into one directory: Gitleaks, OSV-Scanner and Trivy from their GitHub
# releases (versions and SHA-256 in tools.json), Semgrep from .agents/tools/semgrep/requirements.lock and ast-grep
# from .agents/tools/ast-grep. Linux amd64 only. Safe to run again. Needs bun, curl, python3, npm and sha256sum.
set -eu

[ $# -eq 1 ] || { echo "usage: sh scripts/scan/install.sh <dir>" >&2; exit 2; }
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
mkdir -p "$1/bin"
DIR="$(cd "$1" && pwd)"
[ "$(uname -s)-$(uname -m)" = "Linux-x86_64" ] || { echo "the release pins are for Linux x86_64" >&2; exit 1; }

for tool in gitleaks osv-scanner trivy; do
  fields="$(bun -e '
    const [file, name] = process.argv.slice(1);
    const tool = (await Bun.file(file).json())[name];
    console.log([tool.version, tool.url, tool.sha256, tool.binary].join(" "));
  ' "$ROOT/scripts/scan/tools.json" "$tool")"
  set -- $fields
  version="$1" url="$2" sha="$3" binary="$4"
  stamp="$DIR/bin/.$tool-$version"
  [ -x "$DIR/bin/$binary" ] && [ -f "$stamp" ] && continue
  download="$DIR/download-$tool"
  rm -rf "$download" && mkdir -p "$download"
  asset="$download/$(basename "$url")"
  curl -fsSL --retry 3 -o "$asset" "$url"
  echo "$sha  $asset" | sha256sum -c --quiet - || { echo "$tool $version checksum mismatch" >&2; rm -rf "$download"; exit 1; }
  case "$asset" in
    *.tar.gz) tar -xzf "$asset" -C "$download" "$binary" && mv "$download/$binary" "$DIR/bin/$binary" ;;
    *) mv "$asset" "$DIR/bin/$binary" ;;
  esac
  chmod 755 "$DIR/bin/$binary"
  rm -rf "$download" "$DIR/bin/.$tool-"*
  touch "$stamp"
done

LOCK="$ROOT/.agents/tools/semgrep/requirements.lock"
if [ ! -x "$DIR/semgrep/bin/semgrep" ] || ! cmp -s "$LOCK" "$DIR/semgrep/requirements.lock"; then
  rm -rf "$DIR/semgrep"
  python3 -m venv "$DIR/semgrep"
  "$DIR/semgrep/bin/pip" install --quiet --disable-pip-version-check --no-deps -r "$LOCK"
  cp "$LOCK" "$DIR/semgrep/requirements.lock"
fi
ln -sf "$DIR/semgrep/bin/semgrep" "$DIR/bin/semgrep"

AST="$ROOT/.agents/tools/ast-grep"
if [ ! -x "$DIR/ast-grep/node_modules/.bin/ast-grep" ] || ! cmp -s "$AST/package-lock.json" "$DIR/ast-grep/package-lock.json"; then
  rm -rf "$DIR/ast-grep" && mkdir -p "$DIR/ast-grep"
  cp "$AST/package.json" "$AST/package-lock.json" "$DIR/ast-grep/"
  (cd "$DIR/ast-grep" && npm ci --ignore-scripts --no-audit --no-fund --silent)
fi
ln -sf "$DIR/ast-grep/node_modules/.bin/ast-grep" "$DIR/bin/ast-grep"
