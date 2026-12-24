# Settings and the restic runner that backup.sh and restore-drill.sh share. Sourced, never run.
# Its signed build record names this digest, restic's release workflow and tag v0.20.0, and its amd64 program is the one in
# the release that restic's own key signed (checked on 2026-12-24).
RESTIC_IMAGE=ghcr.io/restic/restic:0.20.0@sha256:ccb3af1abb107769156f339823d746722eba67bed2d0590a775a566ae7fc2454
POSTGRES_IMAGE=postgres:18@sha256:f5cbc081c25690710f3fc6f4c61a7565382bae01ca0d0f2028a53d7926b85a20
BUN_IMAGE=oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
env_file=${BACKUP_ENV:-/etc/unset-backup/env}
[[ -r $env_file ]] || { echo "unset-backup: cannot read $env_file" >&2; exit 1; }
set -a
# shellcheck source=/dev/null
. "$env_file"
set +a

COMPOSE_PROJECT=${COMPOSE_PROJECT:-unset-staging}
BACKUP_TARGETS=${BACKUP_TARGETS:-$here/targets}
BACKUP_NETWORK=${BACKUP_NETWORK:-}
for setting in BACKUP_DIR RESTIC_PASSWORD_FILE BACKUP_S3_ENDPOINT BACKUP_S3_BUCKET BACKUP_S3_ACCESS_KEY_FILE \
  BACKUP_S3_SECRET_KEY_FILE; do
  [[ -n ${!setting:-} ]] || { echo "unset-backup: $setting is not set in $env_file" >&2; exit 1; }
done
[[ $BACKUP_DIR == /*/* ]] || { echo "unset-backup: BACKUP_DIR must be an absolute path below /" >&2; exit 1; }
state=$(dirname "$BACKUP_DIR")
[[ -r $BACKUP_TARGETS ]] || { echo "unset-backup: cannot read $BACKUP_TARGETS" >&2; exit 1; }
grep -Eq '^[[:space:]]*(pg|files)[[:space:]]' "$BACKUP_TARGETS" ||
  { echo "unset-backup: $BACKUP_TARGETS lists nothing to back up" >&2; exit 1; }
mkdir -p "$state"
exec 9> "$state/lock"
flock -n 9 || { echo "unset-backup: another backup or drill is running" >&2; exit 1; }

targets() { grep -Ev '^[[:space:]]*(#|$)' "$BACKUP_TARGETS"; }
read_key() { local value; IFS= read -r value < "$1" || :; value=${value%$'\r'}; printf '%s' "$value"; }

# The store's keys go into a file only root reads, in memory where the machine has that, and the file goes on every exit
# but a kill. What a killed run left goes here, at the next start: the lock says that no other run uses it.
private=$state/private
[[ $(stat -f -c %T /run 2> /dev/null) != tmpfs ]] || private=/run/unset-backup/$COMPOSE_PROJECT
restic_env=$private/restic.env
trap 'rm -f "$restic_env"' EXIT
rm -rf "$private" "$state"/drill.*
(umask 077 && mkdir -p "$private" && : > "$restic_env")
{
  printf 'RESTIC_REPOSITORY=s3:%s/%s\n' "$BACKUP_S3_ENDPOINT" "$BACKUP_S3_BUCKET"
  printf 'RESTIC_PASSWORD_FILE=/run/restic/password\n'
  printf 'RESTIC_CACHE_DIR=/cache\n'
  printf 'AWS_ACCESS_KEY_ID=%s\n' "$(read_key "$BACKUP_S3_ACCESS_KEY_FILE")"
  printf 'AWS_SECRET_ACCESS_KEY=%s\n' "$(read_key "$BACKUP_S3_SECRET_KEY_FILE")"
} > "$restic_env"
mkdir -p -m 0700 "$state/cache"

# restic in a throwaway container: the store's keys through an env file, the password file read-only, more
# `docker run` options before `--`.
restic_run() {
  local options=()
  while [[ $# -gt 0 && $1 != -- ]]; do options+=("$1"); shift; done
  shift
  local network=()
  [[ -n $BACKUP_NETWORK ]] && network=(--network "$BACKUP_NETWORK")
  docker run --rm "${network[@]}" --env-file "$restic_env" \
    -v "$RESTIC_PASSWORD_FILE:/run/restic/password:ro" -v "$state/cache:/cache" \
    "${options[@]}" "$RESTIC_IMAGE" "$@"
}
