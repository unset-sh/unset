#!/usr/bin/env bash
# OpenFGA's own database and its own login role, which owns only that database (Alex, 2026-11-25: OpenFGA keeps
# its data in Postgres, in its own database with its own least-privilege role). The password comes from the secret
# file inside the Postgres container, without putting it in a process argument or environment variable.
set -euo pipefail

psql -X -v ON_ERROR_STOP=1 --username postgres --dbname postgres <<'SQL'
-- PostgreSQL 18 pg_read_file and psql \gset keep the value in the session. As with the shell's command
-- substitution, strip trailing newlines; :'pw' quotes the value as a SQL literal.
-- https://www.postgresql.org/docs/18/functions-admin.html#FUNCTIONS-ADMIN-GENFILE
-- https://www.postgresql.org/docs/18/app-psql.html#APP-PSQL-INTERPOLATION
SELECT rtrim(pg_read_file('/run/secrets/openfga_db_password'), E'\n') AS pw \gset
CREATE ROLE openfga LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'pw';
\unset pw
CREATE DATABASE openfga OWNER openfga;
REVOKE ALL ON DATABASE openfga FROM PUBLIC;
SQL
