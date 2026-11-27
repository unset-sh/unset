#!/usr/bin/env bash
# Runs only during the official Postgres image's initialization of an empty volume.
# The role matches the migrator contract in apps/api/src/adapters/postgres/test-database.ts.
set -euo pipefail

psql -X -v ON_ERROR_STOP=1 --username postgres --dbname postgres <<'SQL'
SELECT rtrim(pg_read_file('/run/secrets/pg_migrator_password'), E'\n') AS pw \gset
CREATE ROLE migrator LOGIN NOSUPERUSER NOCREATEDB CREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'pw';
\unset pw
CREATE DATABASE unset OWNER migrator;
REVOKE ALL ON DATABASE unset FROM PUBLIC;
SQL
