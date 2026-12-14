#!/usr/bin/env bash
# One backup of a Compose project's data (targets) into restic on S3, run nightly by unset-backup.timer (README.md).
# Every files target's containers pause first, so the dumps and those volumes show one moment across stores. Then the
# pg targets are dumped and restic takes one snapshot of the dumps and the volumes before the containers resume.
# Keeps 7 daily and 4 weekly snapshots; on Sundays reads back 5% of the data.
set -euo pipefail
source "$(dirname "$0")/common.sh"

paused=()
cleanup() {
  local status=$?
  if [[ ${#paused[@]} -gt 0 ]]; then docker unpause "${paused[@]}" >/dev/null || status=1; fi
  find "$BACKUP_DIR" -mindepth 1 -delete 2>/dev/null || :
  rm -f "$restic_env"
  [[ $status -eq 0 ]] || echo "unset-backup: backup of $COMPOSE_PROJECT failed (exit $status)" >&2
  exit "$status"
}
trap cleanup EXIT

mkdir -p "$BACKUP_DIR"
chmod 0700 "$BACKUP_DIR"
find "$BACKUP_DIR" -mindepth 1 -delete

containers_of() { docker ps -q --filter "volume=${COMPOSE_PROJECT}_$1"; }
one_container_of() {
  local ids
  ids=$(containers_of "$1")
  [[ $(wc -w <<< "$ids") -eq 1 ]] || { echo "unset-backup: expected one running container on $1" >&2; return 1; }
  printf '%s' "$ids"
}

mounts=(-v "$BACKUP_DIR:/data/dumps:ro")
files_volumes=()
while read -r kind name volume _; do
  case $kind in
    files)
      docker volume inspect "${COMPOSE_PROJECT}_$volume" >/dev/null
      mounts+=(-v "${COMPOSE_PROJECT}_$volume:/data/$name:ro")
      files_volumes+=("$volume")
      ;;
    pg | skip) ;;
    *) echo "unset-backup: unknown kind $kind in $BACKUP_TARGETS" >&2; exit 1 ;;
  esac
done < <(targets)

status=0
restic_run -- cat config >/dev/null 2>&1 || status=$?
if [[ $status -eq 10 ]]; then
  restic_run -- init
elif [[ $status -ne 0 ]]; then
  restic_run -- cat config >/dev/null
fi

for volume in "${files_volumes[@]}"; do
  for container in $(containers_of "$volume"); do
    [[ " ${paused[*]} " == *" $container "* ]] && continue
    docker pause "$container" >/dev/null
    paused+=("$container")
  done
done

declare -A globals_done=()
while read -r kind name volume database user; do
  [[ $kind == pg ]] || continue
  container=$(one_container_of "$volume")
  docker exec "$container" pg_dump -U "$user" -Fc "$database" > "$BACKUP_DIR/$name.dump"
  if [[ -z ${globals_done[$volume]:-} ]]; then
    docker exec "$container" pg_dumpall -U "$user" --globals-only > "$BACKUP_DIR/$volume.globals.sql"
    globals_done[$volume]=1
  fi
done < <(targets)

restic_run "${mounts[@]}" -- backup --host "$COMPOSE_PROJECT" --tag nightly /data
if [[ ${#paused[@]} -gt 0 ]]; then docker unpause "${paused[@]}" >/dev/null; fi
paused=()

restic_run -- forget --host "$COMPOSE_PROJECT" --keep-daily 7 --keep-weekly 4 --prune
if [[ $(date +%u) -eq 7 ]]; then
  restic_run -- check --read-data-subset=5%
fi
date -u +%Y-%m-%dT%H:%M:%SZ > "$state/last-success"
