#!/usr/bin/env bash
# Prints the restore's Jobs for what is deployed here, and changes nothing (README, Restore from the backup):
#   ./restore.sh [databases|pds|group-host|rustfs]... > local/restore.yaml   (default: all four)
# backup/restore.yaml names ConfigMaps and the API's image as app/ does. This puts in what deploy.sh made of them, from
# local/app.yaml, and leaves out the Jobs that were not asked for.
set -euo pipefail
cd "$(dirname "$0")"
[[ -f local/app.yaml ]] || { echo "No local/app.yaml: deploy.sh writes it" >&2; exit 1; }
[[ $# -gt 0 ]] || set -- databases pds group-host rustfs
names=()
for name in backup backup-files postgres-client release; do
  hashed=$(grep -oE "^  name: $name-[a-z0-9]{10}$" local/app.yaml | cut -d ' ' -f 4 || :)
  [[ $(wc -w <<< "$hashed") -eq 1 ]] || { echo "local/app.yaml has no single ConfigMap $name" >&2; exit 1; }
  names+=(-e "s/configMapRef: { name: $name }/configMapRef: { name: $hashed }/g" -e "s/configMap: { name: $name }/configMap: { name: $hashed }/g")
done
image=$(grep -oE "[^ ]+/unset/api@sha256:[0-9a-f]{64}" local/app.yaml | sort -u)
[[ $(wc -w <<< "$image") -eq 1 ]] || { echo "local/app.yaml has no single image of the API" >&2; exit 1; }
wanted=" $* "
for name in "$@"; do
  grep -q "^  name: restore-$name$" backup/restore.yaml || { echo "No target $name" >&2; exit 1; }
done
sed "${names[@]}" -e "s|unset/api:release|$image|" backup/restore.yaml |
  awk -v wanted="$wanted" 'BEGIN { RS = "---\n"; ORS = "" }
    { job = $0 ~ /kind: Job/; match($0, /name: restore-[a-z-]+/); name = substr($0, RSTART + 14, RLENGTH - 14)
      if (!job || index(wanted, " " name " ")) print "---\n" $0 }'
