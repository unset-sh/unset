#!/bin/sh
# Restores one target of the chosen set, or the chosen list of deleted accounts, for a pod of restore.yaml:
#   find.sh <target|deletions> <path in the snapshot> <folder>...
# RESTORE_ONLY (plc.*) takes the files of that name alone. RESTORE_SET and RESTORE_DELETIONS are what choose.sh chose. Anything that is not there is a failure.
set -eu
restic() { /bin/sh /backup/restic.sh "$@"; }
target=$1
shift
if [ "$target" = deletions ]; then
  id=${RESTORE_DELETIONS:?}
  [ "$id" != none ] || { echo "WITHOUT a list of deleted accounts, as was asked for"; exit 0; }
else
  restic dump "${RESTORE_SET:?}" /set > /tmp/set
  id=$(sed -n "s/^$target //p" /tmp/set)
fi
[ -n "$id" ] || { echo "The set names no $target" >&2; exit 1; }
echo "$target: snapshot $id"
while [ $# -gt 0 ]; do
  restic restore "$id:$1" --target "$2" ${RESTORE_ONLY:+--include "/$RESTORE_ONLY"}
  shift 2
done
