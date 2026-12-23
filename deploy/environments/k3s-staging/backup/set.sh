#!/bin/sh
# Names the four snapshots of one night together in a snapshot of its own, tagged `set`, whose file /set has a line
# `<target> <id>` for each. A restore takes a set and never one target alone (choose.sh). There is one only when all four
# were saved within an hour of each other and since the night before: a night in which one failed has none, and the last whole one stays the newest.
set -eu
restic() { /bin/sh /backup/restic.sh "$@"; }
restic snapshots --json --host unset-k3s > /tmp/snapshots
jq -r '
  def at: .time[0:19] + "Z" | fromdateiso8601;
  [("databases", "pds", "group-host", "rustfs") as $target
    | [.[] | select(.tags == [$target])] | sort_by(.time) | last | select(. != null) | {$target, id, at: at}]
  | if length == 4 and (map(.at) | max - min <= 3600 and min > now - 26 * 3600) then .[] | "\(.target) \(.id)" else empty end' /tmp/snapshots > /tmp/set
[ -s /tmp/set ] || { echo "No whole set tonight" >&2; exit 0; }
last=$(jq -r '[.[] | select(.tags == ["set"])] | sort_by(.time) | last | .id // empty' /tmp/snapshots)
if [ -n "$last" ]; then
  restic dump "$last" /set > /tmp/last
  if cmp -s /tmp/last /tmp/set; then exit 0; fi
fi
restic backup --quiet --host unset-k3s --tag set --stdin --stdin-filename /set < /tmp/set
echo "One whole set more"
