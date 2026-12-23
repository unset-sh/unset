#!/bin/sh
# restic with the store's keys, for every pod that saves or restores (app/backup.yaml, restore.yaml). The repository is
# the one setting RESTIC_REPOSITORY. `once` makes a repository where there is none; everything else goes to restic.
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
exec restic --retry-lock 30m "$@"
