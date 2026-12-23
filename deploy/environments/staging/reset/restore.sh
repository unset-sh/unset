#!/usr/bin/env bash
# Puts a staging stack back to a backup: every database and volume that backup holds. For going back after the reset
# (README.md), together with the old release and its keys, while the site is still closed to members. Everything written
# since the backup is lost, chat's messages too.
#
#   restore.sh --target <compose project> --backup <snapshot>           says what it would do
#   restore.sh --target <compose project> --backup <snapshot> --run     does it; after a stop, again from the start
#   restore.sh --target <compose project> --backup <snapshot> --finish  once the old release runs: whether everybody
#                                                                       deleted since the backup is deleted again
#   restore.sh --target <compose project> --backup <snapshot> --keep    instead of all this: the new release stays
#
# Only the database containers may run for --run. Use the `targets` the backup was made with (BACKUP_TARGETS).
set -euo pipefail
parts=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
fail() { echo "restore: $*" >&2; exit 1; }
usage() { echo "usage: restore.sh --target <compose project> --backup <snapshot id> [--run | --finish | --keep]" >&2; exit 2; }

target="" backup="" step=look
while [[ $# -gt 0 ]]; do
  case $1 in
    --target) target=${2:-}; shift 2 || usage ;;
    --backup) backup=${2:-}; shift 2 || usage ;;
    --run | --finish | --keep) [[ $step == look ]] || usage; step=${1#--}; shift ;;
    *) usage ;;
  esac
done
[[ $target =~ ^[a-z0-9][a-z0-9_-]*$ && $backup =~ ^[0-9a-f]{8,64}$ ]] || usage

# shellcheck source-path=SCRIPTDIR source=common.sh
source "$parts/common.sh"

# 1. This is the machine and the stack, and the new release was not kept: members write to it from then on.
postgres=$(on_volume postgres-data)
this_machine
[[ ! -e $kept ]] || fail "the new release was kept on $(cat "$kept"): going back would lose what members wrote since"
# The one backup that the reset was allowed with, by its full id from here on. Any other misses or adds something.
[[ -e $allowed ]] || fail "no reset began here, so there is nothing to go back from"
snapshot=$(cat "$allowed")
[[ $snapshot == "$backup"* ]] || fail "the reset was allowed with the backup $snapshot, and only that one leads back"

if [[ $step == keep ]]; then
  [[ ! -e $going_back ]] || fail "going back has begun; finish that first"
  [[ -e $reset_done ]] || fail "the reset has not ended: run reset.sh again to its end, or go back"
  date -u +%Y-%m-%dT%H:%M:%SZ | keep_file "$kept"
  echo "restore: the new release stays, and this command no longer goes back. The site may open"
  exit 0
fi

# with_deleted <SQL>: runs it with those deleted since the backup in the temporary table `gone`.
with_deleted() {
  {
    echo 'BEGIN; CREATE TEMPORARY TABLE gone (did text) ON COMMIT DROP; COPY gone FROM STDIN;'
    cat "$going_back/deleted"
    printf '%s\n' '\.' "$1" 'COMMIT;'
  } | in_unset -At
}

if [[ $step == finish ]]; then
  [[ -e $going_back/restored ]] || fail "nothing was restored, or not to its end"
  # A deletion that failed waits an hour or longer for its next try. Here it is due again at the API's next start.
  left=$(with_deleted "
    UPDATE app.erasure_pending SET next_at = now() WHERE did IN (SELECT did FROM gone);
    SELECT count(*) FROM gone WHERE EXISTS (SELECT 1 FROM app.erasure_pending p WHERE p.did = gone.did)
      OR EXISTS (SELECT 1 FROM auth.account a WHERE a.\"accountId\" = gone.did)
      OR NOT EXISTS (SELECT 1 FROM app.erased_member e WHERE e.did = gone.did);")
  [[ $left == 0 ]] ||
    fail "$left deletions are not repeated yet. Keep the site closed, restart the API (it does 20 at each start), ask again"
  # All of this move at once, so that no half of it can speak for the next one.
  rm -rf "$move.over"
  mv "$move" "$move.over"
  rm -rf "$move.over"
  echo "restore: everybody deleted since the backup is deleted again. The site may open"
  exit 0
fi

# 2. The backup is this stack's and holds everything its list names; nothing but the databases runs.
found=$(restic_run -- snapshots --json "$snapshot")
grep -qF "\"hostname\":\"$target\"" <<< "$found" || fail "$snapshot is not a backup of $target"
listed=$(restic_run -- ls "$snapshot" /data /data/dumps)
databases=() volumes=() servers=()
while read -r kind name volume database user; do
  case $kind in
    pg)
      grep -qxF "/data/dumps/$name.dump" <<< "$listed" || fail "the backup has no $name.dump"
      databases+=("$name $volume $database $user")
      servers+=("$volume")
      ;;
    files)
      grep -qxF "/data/$name" <<< "$listed" || fail "the backup has no $name"
      volumes+=("$name $volume")
      ;;
  esac
done < <(targets)
closed() { only_running "${servers[@]}"; }
closed

echo "restore: $target to $snapshot: ${#databases[@]} databases, ${#volumes[@]} volumes"
[[ $step == run ]] || { echo "restore: dry run, nothing changed"; exit 0; }

# 3. Every writer out first, then who was deleted by now or asked for it: the backup brings them back. The list is kept until
# --finish. A repeat adds who came since to it, and never trusts either alone: a half restored database no longer knows
# those from before. The first time both tables must be there; after a stop they may not be there again yet.
rm -f "$going_back/restored"
none_restarts
known="" gone="" first=yes
[[ ! -e $going_back/deleted ]] || { known=$(cat "$going_back/deleted"); first=no; }
if [[ -n $(in_server -c "SELECT 1 FROM pg_database WHERE datname = 'unset'") ]]; then
  hold
  gone=$(in_unset -At -v "first=$first" << 'SQL'
SELECT query FROM (VALUES
    ('app.erased_member', 'SELECT did FROM app.erased_member'),
    ('app.erasure_pending', $$SELECT did FROM app.erasure_pending WHERE kind = 'deletion'$$)) AS asked (name, query)
  WHERE :'first' = 'yes' OR to_regclass(name) IS NOT NULL \gexec
SQL
  ) || fail "cannot read who was deleted since the backup"
elif [[ $first == yes ]]; then
  fail "there is no database unset, and no list of who was deleted since the backup"
fi
printf '%s\n%s\n' "$known" "$gone" | sed '/^$/d' | sort -u | keep_file "$going_back/deleted"

# 4. Each server's roles as they were, then each database made anew from its dump. The roles' file holds password
# hashes, so it goes from the backup to the server and onto no disk.
roles() { restic_run -- dump "$snapshot" "/data/dumps/$1.globals.sql"; }
roles_done=" "
for row in "${databases[@]}"; do
  read -r name volume database user <<< "$row"
  closed
  container=$(on_volume "$volume")
  if [[ $roles_done != *" $volume "* ]]; then
    # What a later release limited or set on a role is no part of the dump, so it is taken off first.
    docker exec -i "$container" psql -X -q -v ON_ERROR_STOP=1 -U "$user" -d postgres > /dev/null <<'SQL'
SELECT format('ALTER ROLE %I CONNECTION LIMIT -1', rolname), format('ALTER ROLE %I RESET ALL', rolname)
  FROM pg_roles WHERE rolname !~ '^pg_' \gexec
SQL
    # A role that is there already cannot be made again; every other error stops it.
    roles "$volume" | sed -n 's/^CREATE ROLE \(.*\);$/\1/p' |
      while read -r role; do
        docker exec -i "$container" psql -X -q -At -U "$user" -d postgres -c "CREATE ROLE $role" < /dev/null > /dev/null 2>&1 || :
      done
    roles "$volume" | grep -v '^CREATE ROLE ' |
      docker exec -i "$container" psql -X -q -v ON_ERROR_STOP=1 -U "$user" -d postgres > /dev/null
    roles_done+="$volume "
  fi
  closed
  restic_run -- dump "$snapshot" "/data/dumps/$name.dump" |
    docker exec -i "$container" pg_restore --clean --if-exists --create --exit-on-error -U "$user" -d postgres
  if [[ $database == unset ]]; then
    shut
    # The old release's API erases each of them at its start, in every store, as it does for a deletion that stopped.
    with_deleted "
      INSERT INTO app.erasure_pending (did, next_at, kind)
        SELECT did, now(), 'deletion' FROM gone WHERE did NOT IN (SELECT did FROM app.erased_member)
        ON CONFLICT (did) DO UPDATE SET since = now(), next_at = now(), kind = 'deletion';"
  fi
  echo "restore: database $database"
done

# 5. Each volume exactly as it was, owners included; what came later goes.
for row in "${volumes[@]}"; do
  read -r name volume <<< "$row"
  closed
  restic_run -v "${target}_$volume:/data/$name" -- restore "$snapshot:/data/$name" --target "/data/$name" --delete --quiet
  echo "restore: volume $volume"
done

# 6. What no backup holds and the old release cannot read: an older Valkey refuses a newer one's file, and Tap reads again.
for volume in valkey-queue-data tap-data; do
  docker volume inspect "${target}_$volume" > /dev/null 2>&1 || continue
  closed
  docker run --rm --network none -v "${target}_$volume:/data" --entrypoint find "$POSTGRES_IMAGE" /data -mindepth 1 -delete
  echo "restore: emptied $volume"
done
closed
release
keep_file "$going_back/restored" < /dev/null
echo "restore: done. Keep the site closed, start the old release, and when it is healthy run --finish: people deleted
since the backup are back until it says otherwise"
