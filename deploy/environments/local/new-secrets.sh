#!/usr/bin/env bash
# Creates the local environment's secret files, once, on the machine that runs it. Nothing it writes is printed
# or committed (secrets/ is ignored).
# It refuses when ./secrets/ exists, so running it twice cannot change a password Postgres already holds.
set -euo pipefail
cd "$(dirname "$0")"
if [[ -e secrets ]]; then echo "secrets/ exists; delete it and the postgres-data volume to start over" >&2; exit 1; fi
umask 077
mkdir secrets

openssl rand -hex 32 > secrets/postgres-password
openssl rand -hex 32 > secrets/openfga-db-password
openssl rand -hex 32 > secrets/openfga-key
# OpenFGA reads both from /etc/openfga/config.yaml (deploy/services/openfga/compose.yaml).
cat > secrets/openfga-config.yaml <<YAML
datastore:
  uri: postgres://openfga:$(cat secrets/openfga-db-password)@postgres:5432/openfga?sslmode=disable
authn:
  preshared:
    keys: [$(cat secrets/openfga-key)]
YAML
# Compose bind-mounts each file with its host mode, and Postgres and OpenFGA read them as their own users, so the
# files are world-readable while secrets/ itself (0700) keeps other users on this machine out.
chmod 0644 secrets/*
echo "Created deploy/environments/local/secrets/"
