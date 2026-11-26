#!/usr/bin/env bash
# OpenFGA's own database and its own login role, which owns only that database (Alex, 2026-11-25: OpenFGA keeps
# its data in Postgres, in its own database with its own least-privilege role). The password comes from the secret
# file and is passed to psql as a variable, never on a command line or in a log.
set -euo pipefail

password="$(cat /run/secrets/openfga_db_password)"

psql -v ON_ERROR_STOP=1 --username postgres --dbname postgres -v pw="$password" <<'SQL'
CREATE ROLE openfga LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'pw';
CREATE DATABASE openfga OWNER openfga;
REVOKE ALL ON DATABASE openfga FROM PUBLIC;
SQL
