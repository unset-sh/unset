#!/bin/sh
# restic with the store's keys, for every pod that saves or restores (app/backup.yaml, restore.yaml). The repository is
# the one setting RESTIC_REPOSITORY. `once` makes a repository where there is none; `save <target> <...>` saves one
# target; everything else goes to restic.
set -eu
export RESTIC_PASSWORD_FILE=/run/secrets/backup_password RESTIC_CACHE_DIR=/tmp/cache
AWS_ACCESS_KEY_ID=$(cat /run/secrets/backup_writer_access_key)
AWS_SECRET_ACCESS_KEY=$(cat /run/secrets/backup_writer_secret_key)
export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY

if [ "$1" = once ]; then
  status=0
  restic cat config > /dev/null 2>&1 || status=$?
  # 10: there is no repository. Anything else is a store that does not answer or a wrong password, and restic says which.
  case $status in 0) exit 0 ;; 10) exec restic init ;; *) exec restic cat config > /dev/null ;; esac
fi
if [ "$1" = save ]; then
  target=$2
  shift 2
  # restic keeps a snapshot also when it could not read every file, and only its exit code says so
  # (https://restic.readthedocs.io/en/stable/040_backup.html#exit-status-codes). So it gets the target's name afterwards.
  restic --retry-lock 30m backup --quiet --json --host unset-k3s --tag "$target-unfinished" "$@" > /tmp/said ||
    { echo "$target was not saved whole" >&2; exit 1; }
  id=$(jq -r 'select(.message_type == "summary") | .snapshot_id' /tmp/said)
  restic --retry-lock 30m tag --set "$target" "${id:?}"
  # A snapshot gets another ID with its new tag, and names its first one as `original`.
  restic --retry-lock 30m snapshots --json --host unset-k3s --tag "$target" > /tmp/tagged
  id=$(jq -r --arg id "$id" '.[] | select(.original == $id) | .id' /tmp/tagged)
  echo "saved $target ${id:?}"
  exit 0
fi
exec restic --retry-lock 30m "$@"
