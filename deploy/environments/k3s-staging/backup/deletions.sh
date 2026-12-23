#!/bin/bash
# The accounts deleted in the last six weeks, or being deleted, into /data/deletions: `dids`, one DID a line and nothing
# else, and `count`, how many those are, so that an empty list says that it is empty. A restore deletes them again
# (load.sh), because a backup made before still has them. Its login may read this and nothing more.
set -euo pipefail
export PGSSLMODE=verify-full PGSSLROOTCERT=/run/secrets/data-ca.crt PGCONNECT_TIMEOUT=10
export PGHOST=${PG_HOST:?} PGDATABASE=${PG_DATABASE:?} PGUSER=deletion_reader
PGPASSWORD=$(cat /run/secrets/pg_deletion_reader_password)
export PGPASSWORD
rm -f /data/deletions/count
psql -X -q -At -v ON_ERROR_STOP=1 -o /data/deletions/dids -c "
  SELECT did FROM app.erased_member WHERE erased_at > now() - interval '42 days'
  UNION SELECT did FROM app.erasure_pending WHERE kind = 'deletion'"
wc -l < /data/deletions/dids | tr -d ' ' > /data/deletions/count
