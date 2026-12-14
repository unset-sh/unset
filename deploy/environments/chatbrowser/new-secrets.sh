#!/usr/bin/env bash
# The chat browser test's secret files: the local environment's (../local/new-secrets.sh, which it runs first), plus
# what this stack adds in ./secrets: the edge's certificate from the same local CA, the database roles' passwords,
# the API's and the door's seal keyrings, Better Auth's secret and the OAuth keyset. Like the local script, it creates
# only missing files, prints no value and commits nothing (secrets/ is ignored).
set -euo pipefail
cd "$(dirname "$0")"
../local/new-secrets.sh
umask 077
mkdir -p secrets
chmod 0700 secrets
local_secrets=../local/secrets

create() {
  local name=$1
  shift
  [[ -e "secrets/$name" ]] && return 0
  "$@" > "secrets/$name.new"
  mv "secrets/$name.new" "secrets/$name"
  echo "Created deploy/environments/chatbrowser/secrets/$name"
}
random() { openssl rand -hex 32; }
keyring() { printf '{"active":"k1","keys":{"k1":"%s"}}' "$(openssl rand -base64 32)"; }

for role in migrator backend backend-auth door indexer; do create "pg-$role-password" random; done
create better-auth-secret random
create seal-keyring.json keyring
create door-seal-keyring.json keyring

# One P-256 key, as the private JWKS the API's ATPROTO_OAUTH_KEYSET reads.
oauth_keyset() {
  bun -e 'const k = require("node:crypto").generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });
process.stdout.write(JSON.stringify({ keys: [{ ...k, kid: "chatbrowser-1", alg: "ES256" }] }))'
}
create atproto-oauth-keyset.json oauth_keyset

# The edge's certificate, from the PDS's local CA, for both sites, the PDS names the browser visits and Ozone's.
create edge.key openssl ecparam -name prime256v1 -genkey -noout
edge_cert() {
  local names="DNS:local.unset.sh,DNS:local.unset.cc,DNS:pds.local.unset.sh,DNS:plc.local.unset.sh,DNS:ozone.local.unset.sh"
  for n in 1 2 3 4 5; do names="$names,DNS:tester-0$n.pds.local.unset.sh"; done
  openssl req -new -key secrets/edge.key -subj "/CN=local.unset.sh" |
    openssl x509 -req -sha256 -CA "$local_secrets/pds-ca.crt" -CAkey "$local_secrets/pds-ca.key" \
      -set_serial "0x$(openssl rand -hex 16)" -days 825 \
      -extfile <(printf 'subjectAltName=%s\nextendedKeyUsage=serverAuth\n' "$names")
}
create edge.crt edge_cert

# Mutual TLS between web, the door, the API and the image worker (each listens beyond loopback only with it): one CA here
# that signs the API's and the worker's server certificates and the client certificates. The API's also serves as its
# client certificate to the worker; delete secrets/api.crt to reissue one made before that.
p256() { openssl ecparam -name prime256v1 -genkey -noout; }
create internal-ca.key p256
internal_ca() {
  openssl req -x509 -new -sha256 -key secrets/internal-ca.key -days 825 -subj "/CN=chatbrowser internal CA" \
    -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign"
}
create internal-ca.crt internal_ca
# internal_cert <name> <extendedKeyUsage> [subjectAltName]
internal_cert() {
  openssl req -new -key "secrets/$1.key" -subj "/CN=$1" |
    openssl x509 -req -sha256 -CA secrets/internal-ca.crt -CAkey secrets/internal-ca.key \
      -set_serial "0x$(openssl rand -hex 16)" -days 825 \
      -extfile <(printf 'extendedKeyUsage=%s\n%s' "$2" "${3:+subjectAltName=$3}")
}
create api.key p256
create api.crt internal_cert api serverAuth,clientAuth DNS:api
create image-worker.key p256
create image-worker.crt internal_cert image-worker serverAuth DNS:image-worker
for client in web door; do
  create "$client.key" p256
  create "$client.crt" internal_cert "$client" clientAuth
done

# Public halves only: the keys' raw Ed25519 public keys, which the API and the door take as plain settings.
chat_env() {
  printf 'CHAT_TICKET_PUBLIC_KEY=%s\nCHAT_DOOR_PUBLIC_KEY=%s\n' \
    "$(cat "$local_secrets/chat-ticket-public-key")" "$(cat "$local_secrets/chat-door-public-key")"
}
create chat.env chat_env
chmod 0644 secrets/*
