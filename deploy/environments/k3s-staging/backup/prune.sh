#!/bin/sh
# Each night after the backups: names tonight's set (set.sh), and keeps 7 daily and 4 weekly sets, as Compose's backup,
# with the snapshots they name. The newest seven of each target stay too, so that nights without a whole set lose
# nothing. The lists of deleted accounts stay six weeks, which is longer than any set they are needed for. On Sundays it
# reads back 5%. It ends with a failure, which somebody can see, when the newest set is old or the store nearly full.
set -eu
restic() { /bin/sh /backup/restic.sh "$@"; }
/bin/sh /backup/set.sh
restic forget --host unset-k3s --tag set --group-by host,tags --keep-daily 7 --keep-weekly 4
restic forget --host unset-k3s --tag deletions --group-by host,tags --keep-within 42d
restic snapshots --json --host unset-k3s > /tmp/snapshots
: > /tmp/named
# On a line of its own, as below: a list that cannot be read stops this, and never reads as an empty one.
sets=$(jq -r '.[] | select(.tags == ["set"]) | .id' /tmp/snapshots)
for id in $sets; do restic dump "$id" /set >> /tmp/named; done
unneeded=$(jq -r --rawfile named /tmp/named '
  ($named | split("\n") | map(split(" ")[1])) as $kept
  | (map(select(.tags[0] as $t | ["databases", "pds", "group-host", "rustfs"] | index($t)))
      | group_by(.tags[0])[] | sort_by(.time)[:-7][] | select(.id as $id | $kept | index($id) | not)),
    (.[] | select((.tags[0] // "" | endswith("-unfinished")) and (.time[0:19] + "Z" | fromdateiso8601) < now - 86400))
  | .id' /tmp/snapshots)
# shellcheck disable=SC2086
[ -z "$unneeded" ] || restic forget $unneeded
restic prune
if [ "$(date -u +%u)" = 7 ]; then restic check --read-data-subset=5%; else restic check; fi

wrong=0
jq -e 'any(.[]; .tags == ["set"] and (.time[0:19] + "Z" | fromdateiso8601) > now - 26 * 3600)' /tmp/snapshots > /dev/null ||
  { echo "No whole set for over 26 hours: look at last night's backup Jobs" >&2; wrong=1; }
# The store's own volume, where it is in this cluster (../app/backup.env).
if [ -n "${BACKUP_STORE_BYTES:-}" ]; then
  restic stats --mode raw-data --json > /tmp/stats
  used=$(jq -e .total_size /tmp/stats)
  [ "$((used * 10))" -lt "$((BACKUP_STORE_BYTES * 7))" ] ||
    { echo "The store holds $used of $BACKUP_STORE_BYTES bytes: give it more room" >&2; wrong=1; }
fi
exit $wrong
