#!/usr/bin/env bash
# Takes every member's sign-in, rows and unset spaces off a staging stack before the move to the release without
# OpenFGA (README.md). It cannot be undone: going back means the backup named here.
#
#   reset.sh --target <compose project>                      counts only
#   reset.sh --target <compose project> --backup <snapshot>  also checks all that --run asks for, and prints a number
#   reset.sh --target <compose project> --backup <snapshot> --run --counted <that number>  does it
#
# Prints numbers, never whose. Each part can run again after a failure; the database goes last, since it says who the
# members are. Chat's tables, the chat server and the members' copies of their chat keys stay, and the database part
# undoes itself if one of chat's rows changed.
set -euo pipefail
parts=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
fail() { echo "reset: $*" >&2; exit 1; }
usage() { echo "usage: reset.sh --target <compose project> [--backup <snapshot id> [--run --counted <number>]]" >&2; exit 2; }

target="" backup="" counted="" run=off
while [[ $# -gt 0 ]]; do
  case $1 in
    --target) target=${2:-}; shift 2 || usage ;;
    --backup) backup=${2:-}; shift 2 || usage ;;
    --counted) counted=${2:-}; shift 2 || usage ;;
    --run) run=on; shift ;;
    *) usage ;;
  esac
done
[[ $target =~ ^[a-z0-9][a-z0-9_-]*$ ]] || usage
# A full or short id. `latest` would take whatever ran last for the backup somebody checked.
[[ -z $backup || $backup =~ ^[0-9a-f]{8,64}$ ]] || usage
[[ $run == off || (-n $backup && $counted =~ ^[0-9]+$) ]] || usage

# shellcheck source-path=SCRIPTDIR source=common.sh
source "$parts/common.sh"

# 1. This is the machine and the stack.
postgres=$(on_volume postgres-data)
rustfs=$(on_volume rustfs-data)
this_machine
[[ ! -e $going_back ]] || fail "going back is not finished (restore.sh)"
[[ -z $backup || ! -e $reset_done ]] || fail "the reset has ended already: --keep or --run of restore.sh comes next"
pds=$(containers -aq --filter label=com.docker.compose.service=pds)
[[ $(wc -w <<< "$pds") -eq 1 ]] || fail "expected one container of pds"
# The PDS's own user, so the files keep their owner.
pds_user=$(docker inspect -f '{{.Config.User}}' "$pds")
[[ -n $pds_user ]] || pds_user=0:0

# 2. Nothing runs but the stores, chat included. The named backup is this stack's, was made after that, passed its own
# restore drill, and holds what the reset takes away.
stores=(rustfs-data)
while read -r kind _ volume _; do [[ $kind != pg ]] || stores+=("$volume"); done < <(targets)
closed() { only_running "${stores[@]}"; }
# fresh_backup: the named backup's full id. Only before the first deletion.
fresh_backup() {
  local stops=() service id
  for service in api pds; do
    [[ -n $(containers -aq --filter "label=com.docker.compose.service=$service") ]] ||
      fail "cannot tell when the site was closed: the stopped container of $service is gone"
  done
  # When each stopped: a backup from before that misses what was written until then.
  for id in $(containers -aq --filter status=exited); do stops+=("$(docker inspect -f '{{.State.FinishedAt}}' "$id")"); done
  [[ ${#stops[@]} -gt 0 ]] || fail "cannot tell when the site was closed: nothing is stopped"
  snapshot=$(restic_run -- snapshots --json "$backup" |
    docker run --rm -i --network none -v "$parts/fresh-backup.ts:/fresh-backup.ts:ro" "$BUN_IMAGE" \
      bun /fresh-backup.ts "$target" "${stops[@]}") || fail "name a backup made after everything was stopped"
}
check_backup() {
  local listed path passed name
  if [[ -e $allowed ]]; then
    # It began with this one, and only this one holds what is gone by now. How old it is no longer matters.
    snapshot=$(cat "$allowed")
    [[ $snapshot == "$backup"* ]] || fail "this reset began with the backup $snapshot; it goes on with that one only"
  else
    fresh_backup
  fi
  listed=$(restic_run -- ls "$snapshot" /data /data/dumps)
  for path in /data/dumps/unset.dump /data/dumps/openfga.dump /data/pds /data/rustfs; do
    grep -qxF "$path" <<< "$listed" || fail "the backup $backup has no $path"
  done
  # restore-drill.sh writes a line only after it restored that very snapshot: its id, when, and what it read back.
  passed=$({ grep "^$snapshot " "$state/drills" 2> /dev/null || :; } | tail -n 1)
  [[ -n $passed ]] || fail "$backup has not passed a restore drill: restore-drill.sh $backup"
  while read -r name; do
    [[ " $passed " == *" $name "* ]] || fail "the restore drill of $backup did not read back $name"
  done < <(printf '%s\n' unset openfga pds rustfs; targets | awk '$1 != "skip" { print $2 }')
}
if [[ -n $backup ]]; then
  closed
  check_backup
fi

spaces() {
  in_unset -At -c "SELECT \"accountId\" FROM auth.account WHERE \"providerId\" = 'atproto'" |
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
count() {
  in_unset -P footer=off -v end=ROLLBACK < "$parts/database.sql"
  if [[ -z $(containers -q --filter label=com.docker.compose.service=pds) ]]; then
    spaces
  else
    echo "spaces: not counted, the PDS is running"
  fi
  plugin_data
}
echo "reset: $target"
# $(…) forgets `set -e`, and a count that failed must stop it.
counts=$(set -e; count)
printf '%s\n' "$counts"
# One number for all of them and the backup, so what runs is what somebody read.
number=$(printf '%s\n%s\n' "${snapshot:-}" "$counts" | cksum | cut -d ' ' -f 1)
if [[ $run == off ]]; then
  [[ -z $backup ]] || echo "reset: ready. After reading the counts, add: --run --counted $number"
  echo "reset: dry run, nothing changed"
  exit 0
fi
[[ $counted == "$number" ]] || fail "these are not the counts of --counted $counted: count again and read them"

# 4. The members' spaces, what plugins stored, what Tap has read, then the database. No writer gets in meanwhile, and
# each part looks again first.
none_restarts
printf '%s\n' "$snapshot" | keep_file "$allowed"
hold
closed
spaces --run
closed
plugin_data --run
closed
docker run --rm --network none -v "${target}_tap-data:/data" --entrypoint find "$POSTGRES_IMAGE" /data -mindepth 1 -delete
echo "tap: emptied"
closed
in_unset -P footer=off -v end=COMMIT < "$parts/database.sql"
closed
release
date -u +%Y-%m-%dT%H:%M:%SZ | keep_file "$reset_done"
echo "reset: done"
