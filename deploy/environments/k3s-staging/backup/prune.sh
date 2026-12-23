#!/bin/sh
# What the repository keeps: 7 daily and 4 weekly snapshots of each target, as Compose's backup, and the lists of
# deleted accounts for six weeks, which is longer than any backup they are needed for. On Sundays it reads back 5%.
set -eu
restic() { /bin/sh /backup/restic.sh "$@"; }
restic forget --host unset-k3s --tag databases --tag pds --tag group-host --tag rustfs --group-by host,tags \
  --keep-daily 7 --keep-weekly 4
restic forget --host unset-k3s --tag deletions --group-by host,tags --keep-within 42d
restic prune
if [ "$(date -u +%u)" = 7 ]; then restic check --read-data-subset=5%; else restic check; fi
