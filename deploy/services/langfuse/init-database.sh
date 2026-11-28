#!/bin/sh
# Official PostgreSQL image runs this only for a new, empty data volume.
set -eu
LANGFUSE_DATABASE_PASSWORD=$(cat /run/secrets/langfuse_database_password)
: "${LANGFUSE_DATABASE_PASSWORD:?Owner-provided database password is required}"
export LANGFUSE_DATABASE_PASSWORD
psql --no-psqlrc --set ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
\getenv app_password LANGFUSE_DATABASE_PASSWORD
CREATE ROLE langfuse LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT PASSWORD :'app_password';
CREATE DATABASE langfuse OWNER langfuse;
CREATE DATABASE langfuse_shadow OWNER langfuse;
REVOKE ALL ON DATABASE langfuse FROM PUBLIC;
REVOKE ALL ON DATABASE langfuse_shadow FROM PUBLIC;
SQL
unset LANGFUSE_DATABASE_PASSWORD
