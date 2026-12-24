#!/bin/sh
# What a restore takes, for ../restore.sh, as two lines: `set <snapshot>` and `deletions <snapshot>`. RESTORE_DAY
# (2026-12-24) takes that day's last whole set, else the newest. RESTORE_DELETIONS is the list of deleted accounts that
# ../restore.sh has just had saved, and is taken by its ID, whatever its time says. Without it the database is lost: then
# the newest list that is younger than the set and names somebody. One that names nobody may be a new cluster's, whose
# empty database knows nothing of who left. With none of those: `deletions none`. Whatever cannot be read stops here.
set -eu
restic() { /bin/sh /backup/restic.sh "$@"; }
restic snapshots --json --host unset-k3s > /tmp/snapshots
id=$(jq -r --arg day "${RESTORE_DAY:-}" \
  '[.[] | select(.tags == ["set"] and (.time | startswith($day)))] | sort_by(.time) | last | .id // empty' /tmp/snapshots)
[ -n "$id" ] || { echo "No whole set ${RESTORE_DAY:-}" >&2; exit 1; }
restic dump "$id" /set > /tmp/set
databases=$(sed -n 's/^databases //p' /tmp/set)
# An empty list is two bytes: the count alone, "0" (deletions.sh).
list=$(jq -r --arg databases "$databases" --arg last "${RESTORE_DELETIONS:-}" '
  (.[] | select(.id == $databases) | .time) as $since
  | [.[] | select(.tags == ["deletions"])
      | if $last != "" then select(.id == $last)
        else select(.time > $since and (.summary.total_bytes_processed // error("a list without its size")) > 2) end]
  | sort_by(.time) | last | select(. != null) | .id' /tmp/snapshots)
if [ -n "$list" ]; then
  # A list goes back six weeks (deletions.sh): who left before that is in an older backup and on no list.
  jq -e --arg list "$list" --arg databases "$databases" '
    def at($id): .[] | select(.id == $id) | .time[0:19] + "Z" | fromdateiso8601;
    at($list) - at($databases) < 42 * 86400' /tmp/snapshots > /dev/null ||
    { echo "The set is over six weeks older than the list of deleted accounts: members who left would come back" >&2; exit 1; }
  echo "The list of deleted accounts is of $(jq -r --arg id "$list" '.[] | select(.id == $id) | .time' /tmp/snapshots)" >&2
else
  [ -z "${RESTORE_DELETIONS:-}" ] || { echo "The last list of deleted accounts is not in the store" >&2; exit 1; }
  echo "WITHOUT a list of deleted accounts: members who left since the backup come back" >&2
  list=none
fi
echo "set $id"
echo "deletions $list"
