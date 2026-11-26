#!/usr/bin/env bash
# Creates the local environment's secret files on the machine that runs it. Nothing it writes is printed or
# committed (secrets/ is ignored).
# It creates only the files that are missing and never replaces one, so running it again, after a service is added,
# adds that service's files and cannot change a password Postgres already holds. To start over, delete secrets/ and
# the postgres-data volume.
set -euo pipefail
cd "$(dirname "$0")"
umask 077
mkdir -p secrets
chmod 0700 secrets

# Writes secrets/<name> from the command's output, unless the file is there already.
create() {
  local name=$1
  shift
  [[ -e "secrets/$name" ]] && return 0
  "$@" > "secrets/$name.new"
  mv "secrets/$name.new" "secrets/$name"
  echo "Created deploy/environments/local/secrets/$name"
}
random() { openssl rand -hex 32; }

create postgres-password random
create openfga-db-password random
create openfga-key random
# OpenFGA reads both from /etc/openfga/config.yaml (deploy/services/openfga/compose.yaml).
openfga_config() {
  cat <<YAML
datastore:
  uri: postgres://openfga:$(cat secrets/openfga-db-password)@postgres:5432/openfga?sslmode=disable
authn:
  preshared:
    keys: [$(cat secrets/openfga-key)]
YAML
}
create openfga-config.yaml openfga_config

create valkey-password random
# Valkey reads its password from its config file (deploy/services/valkey/compose.yaml); it keeps nothing on disk.
valkey_config() {
  cat <<CONF
bind * -::*
port 6379
requirepass $(cat secrets/valkey-password)
save ""
appendonly no
CONF
}
create valkey.conf valkey_config
# Every copy of web names the day's rate-limit buckets from this key (apps/web/docs/site/running.md).
create rate-limit-key random

# Garage reads these from its environment (deploy/services/garage/compose.yaml); it has no *_FILE form for the
# bucket's key. The key id is GK and 24 hex digits, the form `garage key create` makes.
garage_env() {
  cat <<ENV
GARAGE_RPC_SECRET=$(openssl rand -hex 32)
GARAGE_DEFAULT_ACCESS_KEY=GK$(openssl rand -hex 12)
GARAGE_DEFAULT_SECRET_KEY=$(openssl rand -hex 32)
GARAGE_DEFAULT_BUCKET=unset
ENV
}
create garage.env garage_env

# Compose bind-mounts each file with its host mode, and each service reads its files as its own user, so the files
# are world-readable while secrets/ itself (0700) keeps other users on this machine out.
chmod 0644 secrets/*
# Compose itself reads garage.env on this machine; no container mounts it.
chmod 0600 secrets/garage.env
