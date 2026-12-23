#!/usr/bin/env bash
# Puts a staging stack back to a backup: every database and volume that backup holds. For going back after the reset
# (README.md), together with the old release and its keys. Everything written since the backup is lost.
#
#   restore.sh --target <compose project> --backup <snapshot>        says what it would do
#   restore.sh --target <compose project> --backup <snapshot> --run  does it
#
# Only the database containers may run. Use the `targets` the backup was made with (BACKUP_TARGETS).
set -euo pipefail
fail() { echo "restore: $*" >&2; exit 1; }
usage() { echo "usage: restore.sh --target <compose project> --backup <snapshot id> [--run]" >&2; exit 2; }

target="" backup="" run=off
while [[ $# -gt 0 ]]; do
  case $1 in
    --target) target=${2:-}; shift 2 || usage ;;
    --backup) backup=${2:-}; shift 2 || usage ;;
    --run) run=on; shift ;;
    *) usage ;;
  esac
done
[[ $target =~ ^[a-z0-9][a-z0-9_-]*$ && $backup =~ ^[0-9a-f]{8,64}$ ]] || usage

COMPOSE_PROJECT=$target
# shellcheck source=../backup/common.sh
source "${BACKUP_SCRIPTS:-/opt/unset-backup}/common.sh"
[[ $COMPOSE_PROJECT == "$target" ]] || fail "the backup's settings are for $COMPOSE_PROJECT, not $target"
# shellcheck disable=SC2154 # common.sh makes it
trap 'rm -f "$restic_env"' EXIT

database_of() {
  local ids
  ids=$(docker ps -q --filter "label=com.docker.compose.project=$target" --filter "volume=${target}_$1")
  [[ $(wc -w <<< "$ids") -eq 1 ]] || fail "expected one running container on $1"
  printf '%s' "$ids"
}

# 1. The backup is this stack's and holds everything its list names; nothing but the databases runs.
found=$(restic_run -- snapshots --json "$backup")
grep -qF "\"hostname\":\"$target\"" <<< "$found" || fail "$backup is not a backup of $target"
listed=$(restic_run -- ls "$backup" /data /data/dumps)
databases=() volumes=()
while read -r kind name volume database user; do
  case $kind in
    pg)
      grep -qxF "/data/dumps/$name.dump" <<< "$listed" || fail "the backup has no $name.dump"
      databases+=("$name $volume $database $user")
      ;;
    files)
      grep -qxF "/data/$name" <<< "$listed" || fail "the backup has no $name"
      volumes+=("$name $volume")
      ;;
  esac
done < <(targets)
expected=$(for row in "${databases[@]}"; do read -r _ volume _ _ <<< "$row"; database_of "$volume"; echo; done | sort -u)
running=$(docker ps -q --filter "label=com.docker.compose.project=$target" | sort -u)
[[ $running == "$expected" ]] || fail "more than the databases runs; stop the rest first"

echo "restore: $target to $backup: ${#databases[@]} databases, ${#volumes[@]} volumes"
[[ $run == on ]] || { echo "restore: dry run, nothing changed"; exit 0; }

# 2. Who was deleted by now: the backup may bring them back, so they have to be deleted again afterwards.
for row in "${databases[@]}"; do
  read -r _ volume database user <<< "$row"
  [[ $database == unset ]] || continue
  # shellcheck disable=SC2154 # common.sh makes it
  erased=$state/erased-before-restore-$(date -u +%Y%m%dT%H%M%SZ)
  (umask 077 && docker exec "$(database_of "$volume")" psql -X -At -v ON_ERROR_STOP=1 -U "$user" -d "$database" \
    -c "SELECT did FROM app.erased_member" > "$erased")
  echo "restore: $(wc -l < "$erased" | tr -d ' ') deleted members are in $erased: delete them again"
done

# 3. Each server's roles as they were, then each database made anew from its dump.
roles_done=" "
for row in "${databases[@]}"; do
  read -r name volume database user <<< "$row"
  container=$(database_of "$volume")
  if [[ $roles_done != *" $volume "* ]]; then
    # What a later release limited or set on a role is no part of the dump, so it is taken off first.
    docker exec -i "$container" psql -X -q -v ON_ERROR_STOP=1 -U "$user" -d postgres > /dev/null <<'SQL'
SELECT format('ALTER ROLE %I CONNECTION LIMIT -1', rolname), format('ALTER ROLE %I RESET ALL', rolname)
  FROM pg_roles WHERE rolname !~ '^pg_' \gexec
SQL
    # A role that is there already cannot be made again; every other error stops it.
    restic_run -- dump "$backup" "/data/dumps/$volume.globals.sql" | grep -v '^CREATE ROLE ' > "$state/globals.sql"
    restic_run -- dump "$backup" "/data/dumps/$volume.globals.sql" | sed -n 's/^CREATE ROLE \(.*\);$/\1/p' |
      while read -r role; do
        docker exec -i "$container" psql -X -q -At -U "$user" -d postgres -c "CREATE ROLE $role" < /dev/null > /dev/null 2>&1 || :
      done
    docker exec -i "$container" psql -X -q -v ON_ERROR_STOP=1 -U "$user" -d postgres < "$state/globals.sql" > /dev/null
    rm -f "$state/globals.sql"
    roles_done+="$volume "
  fi
  restic_run -- dump "$backup" "/data/dumps/$name.dump" |
    docker exec -i "$container" pg_restore --clean --if-exists --create --exit-on-error -U "$user" -d postgres
  echo "restore: database $database"
done

# 4. Each volume exactly as it was, owners included; what came later goes.
for row in "${volumes[@]}"; do
  read -r name volume <<< "$row"
  restic_run -v "${target}_$volume:/data/$name" -- restore "$backup:/data/$name" --target "/data/$name" --delete --quiet
  echo "restore: volume $volume"
done

# 5. What no backup holds and the old release cannot read: an older Valkey refuses a newer one's file, and Tap reads again.
for volume in valkey-queue-data tap-data; do
  docker volume inspect "${target}_$volume" > /dev/null 2>&1 || continue
  docker run --rm --network none -v "${target}_$volume:/data" --entrypoint find "$POSTGRES_IMAGE" /data -mindepth 1 -delete
  echo "restore: emptied $volume"
done
echo "restore: done"
