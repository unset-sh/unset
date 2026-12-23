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
# halt <project> <service>...: stops them and leaves the containers, as step 7 of the move does.
halt() {
  local project=$1 service id
  shift
  for service in "$@"; do
    for id in $(containers "$project" "$service"); do docker stop "$id" > /dev/null; done
  done
}
# discard <project> <service>...: step 14.
discard() {
  local project=$1 service id
  shift
  for service in "$@"; do
    for id in $(containers "$project" "$service" -a); do docker rm -f "$id" > /dev/null; done
  done
}
# only_databases <project>: stops everything but the Postgres containers, before a restore.
only_databases() {
  local id
  for id in $(containers "$1"); do
    [[ $(docker inspect -f '{{.Config.Image}}' "$id") == postgres:18* ]] || docker stop "$id" > /dev/null
  done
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
drill() { as_root "$staging/backup/restore-drill.sh"; }
# <project>: the counts, then the reset, with the backup just made.
reset() {
  as_root "$staging/reset/reset.sh" --target "$1"
  as_root "$staging/reset/reset.sh" --target "$1" --backup "$(cat "$work/snapshot")" --run
}
restore() { as_root "$staging/reset/restore.sh" --target "$1" --backup "$(cat "$work/snapshot")" --run; }
