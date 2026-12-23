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
# shellcheck disable=SC2154 # backup/common.sh makes it
trap 'rm -f "$restic_env"' EXIT
# shellcheck disable=SC2034,SC2154 # for restore.sh; backup/common.sh sets `state`
going_back=$state/going-back kept=$state/kept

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

# only_running <volume>...: nothing of the stack runs but the containers on these volumes. A list of what may run, so a
# service nobody thought of stops it too.
only_running() {
  local volume expected
  expected=$(for volume in "$@"; do on_volume "$volume"; echo; done | sort -u)
  [[ $(containers -q | sort -u) == "$expected" ]] || fail "more runs than may; stop everything but the stores first"
}

# hold: from here until `release` no service of the stack can write to `unset`: Docker starts none by itself, no login
# but the superuser's gets in, and whoever is in is put out. It stays so when the script stops half way.
hold() {
  local id
  # Docker leaves a container somebody stopped alone, also after a restart of Docker itself, unless its policy is
  # `always` (https://docs.docker.com/engine/containers/start-containers-automatically/).
  for id in $(containers -aq --filter status=exited --filter status=created); do
    [[ $(docker inspect -f '{{.HostConfig.RestartPolicy.Name}}' "$id") != always ]] || fail "Docker may start $id by itself"
  done
  shut
  in_server -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity
    WHERE datname = 'unset' AND backend_type = 'client backend' AND pid <> pg_backend_pid()" > /dev/null
}
# Superusers are not held to it (https://www.postgresql.org/docs/18/sql-createdatabase.html).
shut() { in_server -c "ALTER DATABASE unset CONNECTION LIMIT 0"; }
release() { in_server -c "ALTER DATABASE unset CONNECTION LIMIT -1"; }
