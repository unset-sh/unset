#!/bin/sh
# What a restore takes, for ../restore.sh, as two lines: `set <snapshot>` and `deletions <snapshot>`. RESTORE_DAY
# (2026-12-24) takes that day's last whole set, else the newest. The list of deleted accounts must be younger than the
# set's databases, because an older one leaves out who was deleted in between. Whatever cannot be read or is not there
# stops here. RESTORE_WITHOUT_LAST_LIST=yes, which a person sets, goes on without a list: then `deletions none`.
set -eu
restic() { /bin/sh /backup/restic.sh "$@"; }
restic snapshots --json --host unset-k3s > /tmp/snapshots
id=$(jq -r --arg day "${RESTORE_DAY:-}" \
  '[.[] | select(.tags == ["set"] and (.time | startswith($day)))] | sort_by(.time) | last | .id // empty' /tmp/snapshots)
[ -n "$id" ] || { echo "No whole set ${RESTORE_DAY:-}" >&2; exit 1; }
restic dump "$id" /set > /tmp/set
databases=$(sed -n 's/^databases //p' /tmp/set)
list=$(jq -r --arg databases "$databases" '
  (.[] | select(.id == $databases) | .time) as $since
  | [.[] | select(.tags == ["deletions"] and .time > $since)] | sort_by(.time) | last | select(. != null)
  | "\(.id) \(.time)"' /tmp/snapshots)
if [ -z "$list" ]; then
  [ "${RESTORE_WITHOUT_LAST_LIST:-}" = yes ] ||
    { echo "No list of deleted accounts that is younger than the set: members who left would come back" >&2; exit 1; }
  echo "WITHOUT a list of deleted accounts: members who left since the backup come back" >&2
  list=none
else
  echo "The list of deleted accounts is of ${list#* }" >&2
fi
echo "set $id"
echo "deletions ${list%% *}"
