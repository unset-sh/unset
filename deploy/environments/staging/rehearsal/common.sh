# shellcheck shell=bash disable=SC2034
# What both rehearsals of the staging move share (README.md). Sourced, never run. For a throwaway machine only.
# REHEARSAL_DIR: an empty private folder. OLD_RELEASE: a checkout of the release staging runs.
[[ ${GITHUB_ACTIONS:-} == true ]] || { echo "rehearsal: runs on a GitHub runner only" >&2; exit 1; }
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)
work=${REHEARSAL_DIR:?} old=${OLD_RELEASE:?}
staging=$root/deploy/environments/staging
fail() { echo "rehearsal: $*" >&2; exit 1; }

# timed <what> <command>...: runs it and writes how long it took into the job summary.
timed() {
  local what=$1 from=$SECONDS
  shift
  "$@"
  note "$what: $((SECONDS - from)) s"
}
note() { echo "- $1" | tee -a "$GITHUB_STEP_SUMMARY"; }

# build <checkout> <tag> <app>...: the images of one release, under unset-rehearsal-<app>:<tag>.
build() {
  local from=$1 tag=$2 app
  shift 2
  for app in "$@"; do
    case $app in
      synapse) docker build -q -t "unset-rehearsal-synapse:$tag" "$from/apps/chat-server-policy" > /dev/null ;;
      door) docker build -q -f "$from/apps/chat-door/Dockerfile" -t "unset-rehearsal-door:$tag" "$from" > /dev/null ;;
      *) docker build -q -f "$from/apps/$app/Dockerfile" -t "unset-rehearsal-$app:$tag" "$from" > /dev/null ;;
    esac
  done
}

containers() { docker ps -q --filter "label=com.docker.compose.project=$1" ${2:+--filter "label=com.docker.compose.service=$2"} "${@:3}"; }
# discard <project> <service>...: step 14.
discard() {
  local project=$1 service id
  shift
  for service in "$@"; do
    for id in $(containers "$project" "$service" -a); do docker rm -f "$id" > /dev/null; done
  done
}
# only <project> databases|stores: stops everything but the Postgres containers, and for `stores` the file store.
only() {
  local id service
  for id in $(containers "$1"); do
    service=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.service"}} {{.Config.Image}}' "$id")
    [[ $service == *" postgres:18"* || ($2 == stores && $service == "rustfs "*) ]] || docker stop "$id" > /dev/null
  done
}
in_server() { docker exec -i "$(containers "$1" postgres)" psql -X -q -At -v ON_ERROR_STOP=1 -U postgres -d postgres -c "$2"; }
# mark <project>: this machine is the one reset.sh and restore.sh may change, as step 3 of the move writes it.
mark() {
  sudo mkdir -p /etc/unset-backup
  echo "$1 $(cat /etc/machine-id) $(in_server "$1" 'SELECT system_identifier FROM pg_control_system()')" |
    sudo sh -c 'umask 077 && cat > /etc/unset-backup/this-stack'
}

# The backup store of backup/compose.yaml with keys of its own, and the settings of backup.sh for <project>.
# store <project> <targets>
store() {
  local name
  mkdir -p "$work/store"
  for name in rustfs-backup backup-writer; do
    printf 'key%s' "$(openssl rand -hex 8)" > "$work/store/$name-access-key"
    openssl rand -hex 32 > "$work/store/$name-secret-key"
  done
  openssl rand -hex 32 > "$work/store/restic-password"
  chmod 0644 "$work"/store/*
  STAGING_SECRETS_DIR=$work/store docker compose -f "$staging/backup/compose.yaml" up -d --wait rustfs-backup
  STAGING_SECRETS_DIR=$work/store docker compose -f "$staging/backup/compose.yaml" run --rm -T backup-account
  cat > "$work/backup.env" <<ENV
COMPOSE_PROJECT=$1
BACKUP_TARGETS=$2
BACKUP_DIR=$work/backup/dumps
RESTIC_PASSWORD_FILE=$work/store/restic-password
BACKUP_S3_ENDPOINT=http://rustfs-backup:9000
BACKUP_S3_BUCKET=unset-backups
BACKUP_S3_ACCESS_KEY_FILE=$work/store/backup-writer-access-key
BACKUP_S3_SECRET_KEY_FILE=$work/store/backup-writer-secret-key
BACKUP_NETWORK=unset-backup_backup
ENV
}
# As root with only these settings, as on the machine.
as_root() { sudo env BACKUP_ENV="$work/backup.env" BACKUP_SCRIPTS="$staging/backup" bash "$@"; }
backup() {
  as_root "$staging/backup/backup.sh" | tee "$work/backup.log"
  sed -n 's/^snapshot \([0-9a-f]*\) saved$/\1/p' "$work/backup.log" > "$work/snapshot"
  [[ -s $work/snapshot ]] || fail "the backup named no snapshot"
}
drill() { as_root "$staging/backup/restore-drill.sh" "$(cat "$work/snapshot")"; }

# stops_at <part of a docker call> <script> <argument>...: kills the script and all it started as it makes that call.
stops_at() {
  local at=$1
  shift
  mkdir -p "$work/stop"
  cat > "$work/stop/docker" <<STUB
#!/usr/bin/env bash
if [[ "\$*" == *"\$STOP_AT"* ]]; then kill -KILL 0; fi
exec $(command -v docker) "\$@"
STUB
  chmod 0755 "$work/stop/docker"
  if sudo env BACKUP_ENV="$work/backup.env" BACKUP_SCRIPTS="$staging/backup" STOP_AT="$at" PATH="$work/stop:$PATH" \
    setsid --fork --wait bash "$@"; then
    fail "it did not stop at: $at"
  fi
  echo "rehearsal: killed at: $at"
}
# no_logins <project>: what a stop half way leaves: no login but the superuser's gets into `unset`.
no_logins() {
  [[ $(in_server "$1" "SELECT datconnlimit FROM pg_database WHERE datname = 'unset'") == 0 ]] || fail "logins get in"
}
# counted <project>: the counts, and the number they give.
counted() {
  as_root "$staging/reset/reset.sh" --target "$1" --backup "$(cat "$work/snapshot")" | tee "$work/reset.log" >&2
  sed -n 's/^reset: ready.*--counted \([0-9]*\)$/\1/p' "$work/reset.log"
}
# reset <project>: killed once the members' spaces are gone, then counted and run again, as README.md says.
reset() {
  local again=(--target "$1" --backup "$(cat "$work/snapshot")" --run --counted) number
  number=$(counted "$1")
  stops_at " -s -- --run" "$staging/reset/reset.sh" "${again[@]}" "$number"
  no_logins "$1"
  ! as_root "$staging/reset/restore.sh" --target "$1" --backup "$(cat "$work/snapshot")" --keep || fail "half a reset was kept"
  number=$(counted "$1")
  as_root "$staging/reset/reset.sh" "${again[@]}" "$number"
}
# restore <project>: killed once `unset` is the old one again, which no longer knows who was deleted since. Then again.
restore() {
  local again=(--target "$1" --backup "$(cat "$work/snapshot")" --run)
  stops_at "/data/dumps/openfga.dump" "$staging/reset/restore.sh" "${again[@]}"
  no_logins "$1"
  as_root "$staging/reset/restore.sh" "${again[@]}"
}
# finish <project>: until everybody deleted since the backup is deleted again, five minutes at most.
finish() {
  local tries
  for tries in {1..20}; do
    ! as_root "$staging/reset/restore.sh" --target "$1" --backup "$(cat "$work/snapshot")" --finish || return 0
    [[ $((tries % 4)) -ne 0 ]] || docker restart "$(containers "$1" api)" > /dev/null
    sleep 15
  done
  fail "deletions were not repeated"
}
