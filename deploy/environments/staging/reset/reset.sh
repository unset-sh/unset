#!/usr/bin/env bash
# Takes every member's sign-in, rows and unset spaces off a staging stack before the move to the release without
# OpenFGA (README.md). It cannot be undone: going back means the backup named here.
#
#   reset.sh --target <compose project>                            counts only, changes nothing
#   reset.sh --target <compose project> --backup <snapshot> --run  does it
#
# Prints numbers, never whose. Each part can run again after a failure; the database goes last, since it says who the
# members are. Chat's tables, the chat server and the members' copies of their chat keys stay, and the database part
# undoes itself if one of chat's rows changed.
set -euo pipefail
parts=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
fail() { echo "reset: $*" >&2; exit 1; }
usage() { echo "usage: reset.sh --target <compose project> [--backup <snapshot id> --run]" >&2; exit 2; }

target="" backup="" run=off
while [[ $# -gt 0 ]]; do
  case $1 in
    --target) target=${2:-}; shift 2 || usage ;;
    --backup) backup=${2:-}; shift 2 || usage ;;
    --run) run=on; shift ;;
    *) usage ;;
  esac
done
[[ $target =~ ^[a-z0-9][a-z0-9_-]*$ ]] || usage
if [[ $run == on ]]; then
  # A full or short id. `latest` would take whatever ran last for the backup somebody checked.
  [[ $backup =~ ^[0-9a-f]{8,64}$ ]] || { echo "reset: --run needs --backup with a snapshot's id" >&2; exit 2; }
fi

# The backup's settings, its restic and its lock, so no backup and no drill runs meanwhile.
COMPOSE_PROJECT=$target
# shellcheck source=../backup/common.sh
source "${BACKUP_SCRIPTS:-/opt/unset-backup}/common.sh"
[[ $COMPOSE_PROJECT == "$target" ]] || fail "the backup's settings are for $COMPOSE_PROJECT, not $target"
# shellcheck disable=SC2154 # common.sh makes it
trap 'rm -f "$restic_env"' EXIT

containers() { docker ps "$@" -q --filter "label=com.docker.compose.project=$target"; }
of() { local service=$1; shift; containers --filter "label=com.docker.compose.service=$service" "$@"; }
one() {
  local ids
  ids=$(of "$@")
  [[ $(wc -w <<< "$ids") -eq 1 ]] || fail "expected one container of $1"
  printf '%s' "$ids"
}

# 1. The stack is the one named, and nothing that writes for members runs.
postgres=$(one postgres)
rustfs=$(one rustfs)
stops=()
for service in web api indexer graph-worker plugin-worker pds tap; do
  if [[ -n $(of "$service") ]]; then
    [[ $run == off ]] || fail "$service is running; stop it first"
    continue
  fi
  # When it stopped: a backup from before that misses what was written until then.
  for id in $(of "$service" -a); do stops+=("$(docker inspect -f '{{.State.FinishedAt}}' "$id")"); done
done
pds=$(one pds -a)
# The PDS's own user, so the files keep their owner.
pds_user=$(docker inspect -f '{{.Config.User}}' "$pds")
[[ -n $pds_user ]] || pds_user=0:0

# 2. The named backup is this stack's, from after the site was closed, and holds what the reset takes away.
if [[ $run == on ]]; then
  [[ ${#stops[@]} -gt 0 ]] || fail "cannot tell when the site was closed: its stopped containers are gone"
  restic_run -- snapshots --json "$backup" |
    docker run --rm -i --network none -v "$parts/fresh-backup.ts:/fresh-backup.ts:ro" "$BUN_IMAGE" \
      bun /fresh-backup.ts "$target" "${stops[@]}" || fail "name a backup made after the site was closed"
  listed=$(restic_run -- ls "$backup" /data /data/dumps)
  for path in /data/dumps/unset.dump /data/dumps/openfga.dump /data/pds /data/rustfs; do
    grep -qxF "$path" <<< "$listed" || fail "the backup $backup has no $path"
  done
fi

in_database() {
  docker exec -i "$postgres" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d unset "$@"
}
spaces() {
  in_database -At -c "SELECT \"accountId\" FROM auth.account WHERE \"providerId\" = 'atproto'" |
    docker run --rm -i --network none --user "$pds_user" --read-only --tmpfs /tmp \
      -v "${target}_pds-data:/home/node" -v "$parts/spaces.ts:/app/reset-spaces.ts:ro" -w /app \
      -e PDS_HOSTNAME -e PDS_DATA_DIRECTORY=/home/node -e PDS_BLOBSTORE_DISK_LOCATION=/home/node/blocks \
      -e PDS_JWT_SECRET -e PDS_ADMIN_PASSWORD -e PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX -e LOG_ENABLED=false \
      --entrypoint node "$(docker inspect -f '{{.Image}}' "$pds")" reset-spaces.ts "$@"
}
# The PDS's code asks for its three secrets at start and uses none of them here, so it gets throwaway ones.
export PDS_HOSTNAME=reset.invalid
PDS_JWT_SECRET=$(openssl rand -hex 16)
PDS_ADMIN_PASSWORD=$(openssl rand -hex 16)
# A first byte of 7f keeps it below the curve's order, so it is always a valid key.
PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX=7f$(openssl rand -hex 31)
export PDS_JWT_SECRET PDS_ADMIN_PASSWORD PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX

plugin_data() { docker exec -i "$rustfs" sh -s -- "$@" < "$parts/plugin-data.sh"; }

# 3. Always the counts first. The database part refuses here what it would refuse later, before anything is gone.
echo "reset: $target"
in_database -P footer=off -v end=ROLLBACK < "$parts/database.sql"
if [[ -z $(of pds) ]]; then spaces; else echo "spaces: not counted, the PDS is running"; fi
plugin_data
if [[ $run == off ]]; then
  echo "reset: dry run, nothing changed"
  exit 0
fi

# 4. The members' spaces, what plugins stored, what Tap has read, then the database.
spaces --run
plugin_data --run
docker run --rm --network none -v "${target}_tap-data:/data" --entrypoint find "$POSTGRES_IMAGE" /data -mindepth 1 -delete
echo "tap: emptied"
in_database -P footer=off -v end=COMMIT < "$parts/database.sql"
echo "reset: done"
