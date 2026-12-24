#!/bin/bash
# Loads one dump into an empty database, as its owner: load.sh <unset|plc|ozone>. It is a new one beside the
# one in use (RESTORE_DATABASE), which ../restore.sh makes. With the app's come the roles, and the
# accounts deleted since the backup are queued to be deleted again, before any API starts. RESTORE_DELETIONS says whether
# there is a list of them (find.sh); without that word, or with a list that is not whole, nothing is loaded.
set -euo pipefail
export PGSSLMODE=verify-full PGSSLROOTCERT=/run/secrets/data-ca.crt PGCONNECT_TIMEOUT=10
name=$1
dump=/data/dumps/$name.dump
case $name in
  unset) export PGHOST=${PG_HOST:?} PGUSER=migrator ;;
  *) export PGHOST=$name-db-rw PGUSER=$name ;;
esac
export PGDATABASE=${RESTORE_DATABASE:?}
PGPASSWORD=$(cat "/run/secrets/pg_${PGUSER}_password")
export PGPASSWORD
work=$(mktemp -d)
sql() { psql -X -q -v ON_ERROR_STOP=1 "$@"; }

# The network rules let a new pod out only some 0.4 s after it starts (measured on K3s), and this Job runs only once.
tries=0
until pg_isready -q -t 3; do
  tries=$((tries + 1))
  [[ $tries -lt 30 ]] || { echo "$PGHOST does not answer; nothing was restored" >&2; exit 1; }
  sleep 1
done

if [[ $name == unset && ${RESTORE_DELETIONS:?} != none ]]; then
  [[ -f /data/deletions/dids && $(cat /data/deletions/count) == "$(wc -l < /data/deletions/dids | tr -d " ")" ]] ||
    { echo "The list of deleted accounts is not whole; nothing was restored" >&2; exit 1; }
fi

tables=$(sql -Atc "SELECT count(*) FROM pg_class WHERE relkind = 'r' AND relnamespace::regnamespace::text !~ '^(pg_|information_schema)'")
[[ $tables == 0 ]] || { echo "$PGDATABASE is not empty; nothing was restored" >&2; exit 1; }

# A new server has none of the app's roles. Only a superuser may name the attributes that every new role lacks anyway, so
# those are left out, and a role that really had one stops the restore. The migration sets the passwords again.
if [[ $name == unset ]]; then
  sed -nE 's/^CREATE ROLE ([a-z_]+);$/\1/p' /data/dumps/unset.globals.sql | while read -r role; do
    [[ $role != postgres && $role != migrator && $role != streaming_replica ]] || continue
    [[ -z $(sql -Atc "SELECT 1 FROM pg_roles WHERE rolname = '$role'" < /dev/null) ]] || continue
    grep -E "^(CREATE|ALTER) ROLE ${role}[ ;]" /data/dumps/unset.globals.sql |
      sed -E '/^ALTER ROLE [a-z_]+ WITH /s/ (NOSUPERUSER|NOCREATEDB|NOREPLICATION|NOBYPASSRLS)//g'
  done > "$work/roles.sql"
  sql --single-transaction -f "$work/roles.sql"
fi

# The rights on Postgres's own functions are the superuser's to give, and each new server or database has them from its
# manifest (../../../services/postgres/kubernetes.yaml). What `migrator` passed on of them comes back here.
pg_restore -l "$dump" | grep -v ' ACL pg_catalog ' > "$work/list"
pg_restore -f - --schema-only "$dump" |
  { grep -E '^GRANT .* ON FUNCTION pg_catalog\..* TO [a-z_]+;$' || :; } > "$work/passed-on.sql"
pg_restore -d "$PGDATABASE" --single-transaction --exit-on-error -L "$work/list" "$dump"
sql --single-transaction -f "$work/passed-on.sql"

# Every table of the dump is there and holds as many rows as the dump has for it, as Compose's drill asks. Counted into a
# file first, so that a dump which cannot be read to its end stops here.
pg_restore --data-only -f - "$dump" |
  awk '/^COPY / { table = $2; rows = 0; copying = 1; next }
       copying && $0 == "\\." { print table, rows; copying = 0; next }
       copying { rows++ }' > "$work/rows"
listed=$(grep -cE '^[0-9]+; [0-9]+ [0-9]+ TABLE DATA ' "$work/list" || :)
made=$(grep -E '^[0-9]+; [0-9]+ [0-9]+ TABLE ' "$work/list" | grep -vcE '^[0-9]+; [0-9]+ [0-9]+ TABLE DATA ' || :)
there=$(sql -Atc "SELECT count(*) FROM pg_class WHERE relkind = 'r' AND relnamespace::regnamespace::text !~ '^(pg_|information_schema)'")
tables=0
while read -r table rows; do
  restored=$(sql -Atc "SELECT count(*) FROM $table" < /dev/null)
  [[ $restored == "$rows" ]] || { echo "$name: a table has $restored rows, its dump $rows" >&2; exit 1; }
  tables=$((tables + 1))
done < "$work/rows"
[[ $tables -gt 0 && $tables == "$listed" && $there == "$made" ]] ||
  { echo "$name: $tables of $listed tables compared, $there of $made there" >&2; exit 1; }
echo "$name: $tables tables, every row count matches its dump"

[[ $name == unset && $RESTORE_DELETIONS != none ]] || exit 0
sql --single-transaction <<'SQL'
CREATE TEMP TABLE gone (did text PRIMARY KEY);
\copy gone FROM /data/deletions/dids
INSERT INTO app.erasure_pending AS held (did, next_at, kind)
SELECT did, now(), 'deletion' FROM gone WHERE NOT EXISTS (SELECT 1 FROM app.erased_member e WHERE e.did = gone.did)
ON CONFLICT (did) DO UPDATE SET next_at = now(), kind = 'deletion',
  since = CASE WHEN held.kind = 'deletion' THEN held.since ELSE now() END;
SQL
echo "$name: $(sql -Atc "SELECT count(*) FROM app.erasure_pending WHERE kind = 'deletion'") deletions are due"
