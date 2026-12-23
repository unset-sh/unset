#!/bin/sh
# Restores one target's snapshot for a pod of restore.yaml: find.sh <target> <path in the snapshot> <folder>...
# RESTORE_DAY (2026-12-24) takes that day's last snapshot; empty takes the newest. No snapshot is a failure, except of
# the list of deleted accounts, which is off until it is turned on.
set -eu
restic() { /bin/sh /backup/restic.sh "$@"; }
target=$1
shift
id=$(restic snapshots --json --host unset-k3s --tag "$target" |
  jq -r --arg day "${RESTORE_DAY:-}" '[.[] | select(.time | startswith($day))] | sort_by(.time) | last | .id // empty')
if [ -z "$id" ]; then
  [ "$target" != deletions ] || { echo "No list of deleted accounts"; exit 0; }
  echo "No snapshot of $target ${RESTORE_DAY:-}" >&2
  exit 1
fi
echo "$target: snapshot $id"
while [ $# -gt 0 ]; do
  restic restore "$id:$1" --target "$2"
  shift 2
done
