#!/bin/sh
# The file store part of the staging reset (README.md): what plugins stored for members, which is all of the bucket
# plugin-data and nothing else. The bucket's name is written here and never an argument, since chat's media and the kept
# evidence are in the same store. Runs inside the `rustfs` container. `plugin-data.sh [--run]` prints numbers only.
set -eu
bucket=plugin-data
case "${1:-}" in "" | --run) ;; *) echo "plugin-data: usage: plugin-data.sh [--run]" >&2; exit 2 ;; esac
store=http://127.0.0.1:9000
host=${store#*://}
read_key() { IFS= read -r value < "$1" || :; printf '%s' "$value" | tr -d '\r' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//'; }
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
# The root key, through a file and never argv.
(umask 077 && printf 'machine %s\nlogin %s\npassword %s\n' "${host%%:*}" \
  "$(read_key /run/secrets/rustfs_access_key)" "$(read_key /run/secrets/rustfs_secret_key)" > "$work/netrc")
ask() { curl -fsS --netrc-file "$work/netrc" --aws-sigv4 "aws:amz:us-east-1:s3" "$@"; }
# The first thousand names left, one a line.
names() {
  ask "$store/$bucket?list-type=2" > "$work/page"
  { sed 's/<Key>/\n<Key>/g' "$work/page" && echo; } | sed -n 's/^<Key>\([^<]*\)<\/Key>.*/\1/p' > "$work/names"
}

names
if [ "${1:-}" != --run ]; then
  more=""
  if grep -q '<IsTruncated>true' "$work/page"; then more=" or more"; fi
  echo "plugin-data: objects: $(wc -l < "$work/names" | tr -d ' ')$more"
  echo "plugin-data: dry run, nothing changed"
  exit 0
fi
gone=0
last=""
while [ -s "$work/names" ]; do
  # The same names again: nothing was deleted, and asking for ever would not change that.
  first=$(sed -n 1p "$work/names")
  [ "$first" != "$last" ] || { echo "plugin-data: an object stays after its deletion" >&2; exit 1; }
  last=$first
  while IFS= read -r name; do
    # `<plugin>/<member DID>.json`, the DID percent-encoded (apps/api libs/plugin-data). Anything else needs a look first.
    case $name in "" | *[!A-Za-z0-9._/:%-]*) echo "plugin-data: an object with an unexpected name" >&2; exit 1 ;; esac
    ask -o /dev/null -X DELETE "$store/$bucket/$(printf '%s' "$name" | sed 's/%/%25/g;s/:/%3A/g')"
    gone=$((gone + 1))
  done < "$work/names"
  names
done
echo "plugin-data: objects deleted: $gone"
echo "plugin-data: done"
