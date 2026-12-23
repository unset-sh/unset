# shellcheck shell=bash source-path=SCRIPTDIR
# What reset.sh and restore.sh share. Sourced, never run. The script that sources it sets `target` and has `fail`.

# Made by hand on the machine this may run on (README.md). No setting names another file.
STACK_FILE=/etc/unset-backup/this-stack
MACHINE_FILE=/etc/machine-id

# The backup's settings, its restic and its lock, so no backup and no drill runs meanwhile. The project comes from
# those settings, never from here or from whoever calls.
unset COMPOSE_PROJECT
# shellcheck source=../backup/common.sh
source "${BACKUP_SCRIPTS:-/opt/unset-backup}/common.sh"
# shellcheck disable=SC2154 # the sourcing script sets it
[[ $COMPOSE_PROJECT == "$target" ]] || fail "the backup's settings are for $COMPOSE_PROJECT, not $target"

# What one move leaves behind for the next command, so that a stop or a restart of the machine loses none of it. One
# folder, so that all of it can go at once.
#   backup      the full id of the only backup this reset was allowed with, written before anything is deleted
#   reset-done  written last, when the reset has ended
#   going-back  who was deleted since the backup, and `restored` once all of it is loaded
#   kept        when somebody said that the new release stays
# shellcheck disable=SC2154 # backup/common.sh sets it
move=$state/move
# shellcheck disable=SC2034 # for the sourcing scripts
allowed=$move/backup reset_done=$move/reset-done going_back=$move/going-back kept=$move/kept
# keep_file <file>: standard input into it, whole or not at all, for root only, and on the disk before anything follows.
keep_file() {
  (umask 077 && mkdir -p "$(dirname "$1")" && cat > "$1.part")
  sync
  mv "$1.part" "$1"
  sync
}
began=$(date -u +%Y-%m-%dT%H:%M:%S)

containers() { docker ps "$@" --filter "label=com.docker.compose.project=$target"; }
# The one running container on a volume of the stack.
on_volume() {
  local ids
  ids=$(containers -q --filter "volume=${target}_$1")
  [[ $(wc -w <<< "$ids") -eq 1 ]] || fail "expected one running container on $1"
  printf '%s' "$ids"
}
in_unset() { docker exec -i "$postgres" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d unset "$@"; }
in_server() { docker exec -i "$postgres" psql -X -q -At -v ON_ERROR_STOP=1 -U postgres -d postgres "$@"; }

# this_machine: the file somebody made here on purpose names this stack, this machine and this Postgres server.
this_machine() {
  local owner project machine server
  [[ -f $STACK_FILE && ! -L $STACK_FILE ]] || fail "this machine is not marked for it: no $STACK_FILE"
  owner=$(stat -c '%u %a' "$STACK_FILE")
  [[ $owner == "0 600" ]] || fail "$STACK_FILE must be root's, mode 600"
  read -r project machine server < "$STACK_FILE" || :
  [[ $project == "$target" ]] || fail "this machine is marked for another stack than $target"
  [[ -n $machine && $machine == "$(cat "$MACHINE_FILE")" ]] || fail "$STACK_FILE was made on another machine"
  [[ -n $server && $server == "$(in_server -c 'SELECT system_identifier FROM pg_control_system()')" ]] ||
    fail "$STACK_FILE names another Postgres server"
}

# only_running <volume>...: nothing of the stack runs but the containers on these volumes, and none started since this
# command did, also not for a moment. A list of what may run, so a service nobody thought of stops it too.
only_running() {
  local volume expected started
  expected=$(for volume in "$@"; do on_volume "$volume"; echo; done | sort -u)
  [[ $(containers -q | sort -u) == "$expected" ]] || fail "more runs than may; stop everything but the stores first"
  # shellcheck disable=SC2046 # one word for each container
  started=$(docker inspect -f '{{.State.StartedAt}}' $(containers -aq) | sort | tail -n 1)
  [[ ${started:0:19} < $began ]] || fail "something of the stack started meanwhile; stop it and run this again"
}

# none_restarts: Docker starts nothing that is stopped now. So only a person or a deployment can, and only_running sees it.
none_restarts() {
  local id
  # Docker leaves a container somebody stopped alone, also after a restart of Docker itself, unless its policy is
  # `always` (https://docs.docker.com/engine/containers/start-containers-automatically/).
  for id in $(containers -aq --filter status=exited --filter status=created); do
    [[ $(docker inspect -f '{{.HostConfig.RestartPolicy.Name}}' "$id") != always ]] || fail "Docker may start $id by itself"
  done
}

# hold: from here until `release` no login but the superuser's gets into `unset`, and whoever is in is put out. It stays so
# when the script stops half way.
hold() {
  local inside="FROM pg_stat_activity WHERE datname = 'unset' AND backend_type = 'client backend'"
  shut
  # Waits up to ten seconds for each: until it is gone, what it was doing can still be saved.
  in_server -c "SELECT pg_terminate_backend(pid, 10000) $inside" > /dev/null
  [[ $(in_server -c "SELECT count(*) $inside") == 0 ]] || fail "somebody is still in the database; run this again"
}
# Superusers are not held to it (https://www.postgresql.org/docs/18/sql-createdatabase.html).
shut() { in_server -c "ALTER DATABASE unset CONNECTION LIMIT 0"; }
release() { in_server -c "ALTER DATABASE unset CONNECTION LIMIT -1"; }
