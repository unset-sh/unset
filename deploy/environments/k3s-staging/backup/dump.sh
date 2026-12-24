#!/bin/bash
# Dumps the three databases into /data/dumps, each as its owner over TLS: this cluster has no superuser login. The
# owner of the app's database also reads the roles, which the servers of the others have none of.
set -euo pipefail
export PGSSLMODE=verify-full PGSSLROOTCERT=/run/secrets/data-ca.crt PGCONNECT_TIMEOUT=10
app=${PG_DATABASE:?}
as() { PGHOST=$1 PGUSER=$2 PGPASSWORD=$(cat "/run/secrets/pg_$2_password") "${@:3}"; }
as "${PG_HOST:?}" migrator pg_dump -Fc -f /data/dumps/unset.dump "$app"
as "$PG_HOST" migrator pg_dumpall --database="$app" --globals-only --no-role-passwords -f /data/dumps/unset.globals.sql
as plc-db-rw plc pg_dump -Fc -f /data/dumps/plc.dump plc
as ozone-db-rw ozone pg_dump -Fc -f /data/dumps/ozone.dump ozone
