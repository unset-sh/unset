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
# maxmemory sits under the container's 256m limit and noeviction refuses writes at it, so a full store answers
# errors instead of being OOM-killed with the plugin event stream in it.
valkey_config() {
  cat <<CONF
bind * -::*
port 6379
requirepass $(cat secrets/valkey-password)
save ""
appendonly no
maxmemory 192mb
maxmemory-policy noeviction
CONF
}
create valkey.conf valkey_config
# Every copy of web names the day's rate-limit buckets from this key (apps/web/docs/site/running.md).
create rate-limit-key random

# RustFS reads the root key from these files (deploy/services/rustfs/compose.yaml). The image's built-in default
# root credentials are never written.
create rustfs-access-key random
create rustfs-secret-key random
# Synapse's own key to its media bucket (deploy/services/synapse media-account.sh makes it in RustFS), and the same
# pair as boto3's shared credentials file, which Synapse's S3 storage provider reads.
create synapse-media-access-key bash -c 'printf "synapse%s" "$(openssl rand -hex 8)"'
create synapse-media-secret-key random
synapse_media_credentials() {
  printf '[default]\naws_access_key_id = %s\naws_secret_access_key = %s\n' \
    "$(cat secrets/synapse-media-access-key)" "$(cat secrets/synapse-media-secret-key)"
}
create synapse-media-credentials synapse_media_credentials
# The API's key to the same bucket, which deletes a member's files and nothing else (media-deleter-policy.json).
create synapse-media-deleter-access-key bash -c 'printf "deleter%s" "$(openssl rand -hex 8)"'
create synapse-media-deleter-secret-key random

# The PDS reads these through its entrypoint (deploy/services/pds/compose.yaml). The rotation key is a secp256k1
# private key as 32 bytes of hex, made the way bluesky-social/pds installer.sh makes it.
create pds-jwt-secret random
create pds-admin-password random
k256() { openssl ecparam -name secp256k1 -genkey -noout -outform DER | tail -c +8 | head -c 32 | xxd -p -c 32; }
create pds-plc-rotation-key k256
create plc-db-password random

# The PDS's HTTPS, so the API reaches it as it would any PDS: a CA made here and trusted only by this stack's API
# (NODE_EXTRA_CA_CERTS) and testers, and one certificate for the names in deploy/services/pds/compose.yaml.
p256() { openssl ecparam -name prime256v1 -genkey -noout; }
create pds-ca.key p256
create pds-tls.key p256
pds_ca() {
  openssl req -x509 -new -sha256 -key secrets/pds-ca.key -days 825 -subj "/CN=unset local PDS CA" \
    -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign"
}
create pds-ca.crt pds_ca
pds_tls() {
  local names="DNS:pds.local.unset.sh,DNS:plc.local.unset.sh,DNS:ozone.local.unset.sh"
  for n in 1 2 3 4 5; do names="$names,DNS:tester-0$n.pds.local.unset.sh"; done
  openssl req -new -key secrets/pds-tls.key -subj "/CN=pds.local.unset.sh" |
    openssl x509 -req -sha256 -CA secrets/pds-ca.crt -CAkey secrets/pds-ca.key -set_serial "0x$(openssl rand -hex 16)" \
      -days 825 -extfile <(printf 'subjectAltName=%s\nextendedKeyUsage=serverAuth\n' "$names")
}
create pds-tls.crt pds_tls

# Ozone reads these through its entrypoint (deploy/services/ozone/compose.yaml); its signing key is a secp256k1 key
# like the PDS's rotation key.
create ozone-signing-key k256
create ozone-admin-password random
create ozone-db-password random

# unset.cc chat (deploy/services/synapse). Synapse's signing key is "ed25519 <key id> <seed>",
# the seed 32 random bytes as unpadded Base64; its database password reaches it inside a config file, as OpenFGA's does.
create synapse-signing-key bash -c 'printf "ed25519 a_local %s\n" "$(openssl rand 32 | base64 | tr -d =)"'
create synapse-macaroon-secret-key random
create synapse-form-secret random
create synapse-db-password random
synapse_database() {
  cat <<YAML
database:
  name: psycopg2
  args: { host: synapse-db, dbname: synapse, user: synapse, password: $(cat secrets/synapse-db-password), sslmode: disable }
YAML
}
create synapse-database.yaml synapse_database
# The API's chat ticket and erase keys and the chat door's key (Ed25519, PKCS #8 PEM), and their raw public halves as base64url,
# which Synapse's ticket login reads. Bun's node:crypto, since macOS's LibreSSL has no Ed25519.
ed25519_key() {
  bun -e 'process.stdout.write(require("node:crypto").generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }))'
}
raw_public() {
  bun -e 'const c = require("node:crypto"); process.stdout.write(c.createPublicKey(require("node:fs").readFileSync(process.argv[1])).export({ format: "jwk" }).x)' "secrets/$1"
}
create chat-ticket-signing-key ed25519_key
create chat-door-signing-key ed25519_key
create chat-erase-signing-key ed25519_key
create chat-ticket-public-key raw_public chat-ticket-signing-key
create chat-door-public-key raw_public chat-door-signing-key
create chat-erase-public-key raw_public chat-erase-signing-key

# Compose bind-mounts each file with its host mode, and each service reads its files as its own user, so the files
# are world-readable while secrets/ itself (0700) keeps other users on this machine out.
chmod 0644 secrets/*
