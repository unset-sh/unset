#!/bin/bash
# The accounts deleted in the last six weeks, or being deleted, into /data/deletions: one DID a line and nothing else. A restore
# deletes them again (load.sh), because a backup made before still has them.
set -euo pipefail
export PGSSLMODE=verify-full PGSSLROOTCERT=/run/secrets/data-ca.crt PGCONNECT_TIMEOUT=10
export PGHOST=${PG_HOST:?} PGDATABASE=${PG_DATABASE:?} PGUSER=migrator
PGPASSWORD=$(cat /run/secrets/pg_migrator_password)
export PGPASSWORD
psql -X -q -At -v ON_ERROR_STOP=1 -o /data/deletions/dids -c "
  SELECT did FROM app.erased_member WHERE erased_at > now() - interval '42 days'
  UNION SELECT did FROM app.erasure_pending WHERE kind = 'deletion'"
