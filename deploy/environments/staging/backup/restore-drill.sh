#!/usr/bin/env bash
# restore-drill.sh [snapshot id]
# Proves a backup reads back, the latest unless one is named (README.md): restores it into a scratch directory, loads
# every dump into a scratch Postgres with no network and compares each table's rows with its dump, checks every SQLite
# file, and compares each files target's file count with the snapshot's. Touches nothing in the running stack. When it
# passes it adds a line to `drills` beside BACKUP_DIR: the snapshot's full id, when, and each target it read back.
set -euo pipefail
source "$(dirname "$0")/common.sh"

scratch=$(mktemp -d "$state/drill.XXXXXX")
database=unset-backup-drill-$$
cleanup() {
  local status=$?
  docker rm -f -v "$database" >/dev/null 2>&1 || :
  rm -rf "$scratch" "$restic_env"
  [[ $status -eq 0 ]] || echo "unset-backup: drill of $COMPOSE_PROJECT failed (exit $status)" >&2
  exit "$status"
}
trap cleanup EXIT
fail() { echo "unset-backup: $*" >&2; exit 1; }

asked=${1:-latest}
[[ $# -le 1 && $asked =~ ^(latest|[0-9a-f]{8,64})$ ]] || fail "name one snapshot by its id, or none"
# One id from here on: a backup made meanwhile would change what `latest` means. restic takes no --host beside an id.
which=("$asked")
[[ $asked != latest ]] || which+=(--host "$COMPOSE_PROJECT")
found=$(restic_run -- snapshots --json "${which[@]}")
snapshot=$(grep -oE '"id":"[0-9a-f]{64}"' <<< "$found" | cut -d '"' -f 4 || :)
[[ $snapshot =~ ^[0-9a-f]{64}$ && $found == *"\"hostname\":\"$COMPOSE_PROJECT\""* ]] ||
  fail "$asked is no single backup of $COMPOSE_PROJECT"
read_back=()

restic_run -v "$scratch:/restore" -- restore "$snapshot" --target /restore
data=$scratch/data

docker run -d --name "$database" --network none -e POSTGRES_HOST_AUTH_METHOD=trust \
  -v "$data/dumps:/dumps:ro" "$POSTGRES_IMAGE" >/dev/null
for _ in $(seq 1 60); do
  # Not a pipe: grep -q leaves at the first match, and a writer cut off there would count as no match.
  if grep -q 'PostgreSQL init process complete' <<< "$(docker logs "$database" 2>&1)" &&
    docker exec "$database" pg_isready -q -U postgres; then
    break
  fi
  sleep 1
done
docker exec "$database" pg_isready -q -U postgres || fail "scratch Postgres did not start"
psql() { docker exec "$database" psql -X -q -v ON_ERROR_STOP=1 -U postgres "$@"; }

while read -r kind name volume _; do
  case $kind in
    pg)
      [[ -s $data/dumps/$volume.globals.sql ]] || fail "no roles dump for $volume"
      psql -c "CREATE DATABASE \"drill_$name\""
      docker exec "$database" pg_restore -U postgres --no-owner --no-acl --exit-on-error -d "drill_$name" \
        "/dumps/$name.dump"
      tables=0
      while read -r table rows; do
        restored=$(psql -d "drill_$name" -tAc "SELECT count(*) FROM $table")
        [[ $restored -eq $rows ]] || fail "$name $table has $restored rows, its dump $rows"
        tables=$((tables + 1))
      done < <(docker exec "$database" sh -c "pg_restore --data-only -f - /dumps/$name.dump" |
        awk '/^COPY / { table = $2; rows = 0; copying = 1; next }
             copying && $0 == "\\." { print table, rows; copying = 0; next }
             copying { rows++ }')
      echo "$name: $tables tables, every row count matches its dump"
      read_back+=("$name")
      ;;
    files)
      [[ -d $data/$name ]] || fail "$name is missing from the snapshot"
      restored=$(find "$data/$name" -type f | wc -l)
      listed=$(restic_run -- ls --json --recursive "$snapshot" "/data/$name" |
        grep -c '"type":"file"' || :)
      [[ $restored -eq $listed ]] || fail "$name restored $restored files, the snapshot lists $listed"
      echo "$name: $restored files, as the snapshot lists"
      read_back+=("$name")
      ;;
  esac
done < <(targets)

mapfile -t sqlite < <(cd "$data" && find . -type f -name '*.sqlite' | sed 's|^\./||')
if [[ ${#sqlite[@]} -gt 0 ]]; then
  docker run --rm --network none -v "$data:/data" -w /data "$BUN_IMAGE" bun -e '
    import { Database } from "bun:sqlite";
    let bad = 0;
    for (const path of process.argv.slice(1)) {
      const rows = new Database(path).query("PRAGMA integrity_check").values().flat();
      if (rows.length !== 1 || rows[0] !== "ok") { console.error(`${path}: ${rows.join("; ")}`); bad++; }
    }
    console.log(`${process.argv.length - 1 - bad} SQLite files report ok`);
    process.exit(bad ? 1 : 0);' "${sqlite[@]}"
fi
echo "$snapshot $(date -u +%Y-%m-%dT%H:%M:%SZ) ${read_back[*]}" >> "$state/drills"
echo "drill passed"
