#!/usr/bin/env bash
# Runs unset.cc chat beside unset-local (swap-app.sh) as http://chat.localhost:3010: Synapse and its database, RustFS
# holding Synapse's files, the chat door with the chat page, and an edge on 127.0.0.1:3010 (traefik/chat.yaml, and chat-matrix.yaml generated from
# deploy/services/synapse/client-allowlist.json). chat.localhost is its own site, apart from localhost, and Chrome treats *.localhost as a secure context, so the door's __Host- cookies and WebAuthn work
# over http. Web and the API get their chat settings from swap-app.sh, which needs this run first.
# It touches no existing container: it replaces only the five below, built from this checkout's HEAD. Synapse's data
# stays in the volumes unset-local-synapse-data and unset-local-synapse-media. The door's tables come from the API's migrations (swap-app.sh --migrate).
#
# Secrets: it writes only the missing files in $UNSET_SECRETS (default ~/.unset/local), never prints one, and mounts
# them read-only. The door signs in to the API with a client certificate from its own CA, so the API's client CA file
# becomes backend_client_ca.crt, web's CA and the door's together (swap-app.sh).
set -euo pipefail

cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
tag=$(git rev-parse --short=7 HEAD)
here=deploy/environments/local
secrets=${UNSET_SECRETS:-$HOME/.unset/local}
worker=${UNSET_WORKER_SECRETS:-$HOME/.unset/local-worker}

umask 077
# Writes $secrets/<name> from the command's output, unless the file is there already. Read-only for every user, like
# the files beside it: each container reads its mounts as its own user, and $secrets itself is 0700.
create() {
  local name=$1
  shift
  [[ -e "$secrets/$name" ]] && return 0
  "$@" > "$secrets/$name.new"
  chmod 0444 "$secrets/$name.new"
  mv "$secrets/$name.new" "$secrets/$name"
  echo "Created $secrets/$name"
}
random() { openssl rand -hex 32; }
p256() { openssl ecparam -name prime256v1 -genkey -noout; }
# Bun's node:crypto, since macOS's LibreSSL has no Ed25519 (as in new-secrets.sh).
ed25519_key() {
  bun -e 'process.stdout.write(require("node:crypto").generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }))'
}
raw_public() {
  bun -e 'const c = require("node:crypto"); process.stdout.write(c.createPublicKey(require("node:fs").readFileSync(process.argv[1])).export({ format: "jwk" }).x)' "$secrets/$1"
}

for key in chat_ticket chat_erase chat_door; do
  create "${key}_signing_key" ed25519_key
  create "${key}_public_key" raw_public "${key}_signing_key"
done
create chat_door_seal_keyring bash -c 'printf "{\"active\":\"k1\",\"keys\":{\"k1\":\"%s\"}}" "$(openssl rand -base64 32)"'
create synapse_signing_key bash -c 'printf "ed25519 a_local %s\n" "$(openssl rand 32 | base64 | tr -d =)"'
create synapse_macaroon_secret_key random
create synapse_form_secret random
create synapse_db_password random
synapse_database() {
  printf 'database:\n  name: psycopg2\n  args: { host: synapse-db, dbname: synapse, user: synapse, password: %s, sslmode: disable }\n' \
    "$(cat "$secrets/synapse_db_password")"
}
create synapse_database.yaml synapse_database
# RustFS's root key, Synapse's key to its bucket (also as boto3's credentials file) and the API's delete-only one, which
# deploy/services/synapse/media-account.sh makes from the root key.
create chat_rustfs_access_key random
create chat_rustfs_secret_key random
create synapse_media_access_key bash -c 'printf "synapse%s" "$(openssl rand -hex 8)"'
create synapse_media_secret_key random
synapse_media_credentials() {
  printf '[default]\naws_access_key_id = %s\naws_secret_access_key = %s\n' \
    "$(cat "$secrets/synapse_media_access_key")" "$(cat "$secrets/synapse_media_secret_key")"
}
create synapse_media_credentials synapse_media_credentials
create synapse_media_deleter_access_key bash -c 'printf "deleter%s" "$(openssl rand -hex 8)"'
create synapse_media_deleter_secret_key random
create chat_door_ca.key p256
door_ca() {
  openssl req -x509 -new -sha256 -key "$secrets/chat_door_ca.key" -days 825 -subj "/CN=unset local chat door CA" \
    -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign"
}
create chat_door_ca.crt door_ca
create chat_door.key p256
door_cert() {
  openssl req -new -key "$secrets/chat_door.key" -subj "/CN=chat-door" |
    openssl x509 -req -sha256 -CA "$secrets/chat_door_ca.crt" -CAkey "$secrets/chat_door_ca.key" \
      -set_serial "0x$(openssl rand -hex 16)" -days 825 -extfile <(printf 'extendedKeyUsage=clientAuth\n')
}
create chat_door.crt door_cert
create backend_client_ca.crt cat "$secrets/client-ca.crt" "$secrets/chat_door_ca.crt"

for network in unset-local_internal unset-local_data unset-local_published; do
  docker network inspect "$network" > /dev/null 2>&1 || { echo "Missing network $network: is unset-local up?" >&2 && exit 1; }
done
# Synapse may push only to the door's count port, so the door holds a fixed address (chat-synapse.yaml) that dynamic
# ones (ip_range) never take, as in deploy/services/synapse/compose.yaml.
docker network inspect unset-local_chat > /dev/null 2>&1 ||
  docker network create --internal --subnet=10.250.39.16/28 --ip-range=10.250.39.24/29 unset-local_chat > /dev/null
docker network inspect unset-local_synapse-db > /dev/null 2>&1 || docker network create --internal unset-local_synapse-db > /dev/null
# Fixed subnets beside unset-local_chat's, so they never wait on Docker's address pools, which other stacks fill.
for network in synapse-media:10.250.39.32/28 media-delete:10.250.39.48/28; do
  docker network inspect "unset-local_${network%%:*}" > /dev/null 2>&1 ||
    docker network create --internal --subnet="${network#*:}" "unset-local_${network%%:*}" > /dev/null
done
mount() { printf -- "--volume=%s:%s:ro" "$1" "$2"; }
hardened=(--read-only --cap-drop=ALL --security-opt=no-new-privileges)
# The RustFS 1.0.7 image deploy/services/rustfs/compose.yaml pins.
rustfs_image=rustfs/rustfs:1.0.7@sha256:69bd3c4d8d79b74723bfd68c9fbd9085155d4d4b44a5a136d87502f3075cc68c

echo "Building unset-chat-door:$tag and unset-synapse:$tag"
docker build --quiet -f apps/chat-door/Dockerfile -t "unset-chat-door:$tag" . > /dev/null
docker build --quiet -t "unset-synapse:$tag" apps/chat-server-policy > /dev/null

# Stops and removes one of this script's containers, so a second run starts it again from the new images.
replace() { docker container inspect "$1" > /dev/null 2>&1 && docker stop "$1" > /dev/null && docker rm "$1" > /dev/null || true; }
# Waits for the container's health check (the same as swap-app.sh's).
healthy() {
  for _ in $(seq 90); do
    case $(docker inspect --format '{{.State.Health.Status}}' "$1") in
      healthy) echo "$1 is healthy" && return 0 ;;
      unhealthy) break ;;
    esac
    sleep 1
  done
  echo "$1 did not become healthy; see docker logs $1" >&2
  exit 1
}

replace unset-local-synapse-db-1
docker run --detach --name unset-local-synapse-db-1 --restart=unless-stopped \
  --network=unset-local_synapse-db --network-alias=synapse-db --security-opt=no-new-privileges \
  --cap-drop=ALL --cap-add=CHOWN --cap-add=SETUID --cap-add=SETGID --cap-add=DAC_OVERRIDE --cap-add=FOWNER \
  --env=POSTGRES_USER=synapse --env=POSTGRES_DB=synapse --env=POSTGRES_INITDB_ARGS="--encoding=UTF8 --locale=C" \
  --env=POSTGRES_PASSWORD_FILE=/run/secrets/synapse_db_password \
  --volume=unset-local-synapse-data:/var/lib/postgresql \
  "$(mount "$secrets/synapse_db_password" /run/secrets/synapse_db_password)" \
  --health-cmd="pg_isready -U synapse" --health-interval=5s --health-timeout=5s --health-retries=10 \
  postgres:18@sha256:f5cbc081c25690710f3fc6f4c61a7565382bae01ca0d0f2028a53d7926b85a20 > /dev/null
healthy unset-local-synapse-db-1

# Synapse's media store only (deploy/services/rustfs/compose.yaml); the API reaches it on unset-local_media-delete.
replace unset-local-chat-rustfs-1
rustfs=deploy/services/rustfs
docker create --name unset-local-chat-rustfs-1 --restart=unless-stopped --tmpfs=/tmp "${hardened[@]}" \
  --network=unset-local_synapse-media --network-alias=rustfs \
  --env=RUSTFS_ACCESS_KEY_FILE=/run/secrets/rustfs_access_key --env=RUSTFS_SECRET_KEY_FILE=/run/secrets/rustfs_secret_key \
  --env=RUSTFS_ADDRESS=:9000 --env=RUSTFS_REGION=us-east-1 --env=RUSTFS_CONSOLE_ENABLE=false \
  --env=RUSTFS_CHECK_UPDATE=false --env=RUSTFS_WEBDAV_ENABLE=false --env=RUSTFS_FTP_ENABLE=false \
  --env=RUSTFS_FTPS_ENABLE=false --env=RUSTFS_SFTP_ENABLE=false --env=RUSTFS_KEYSTONE_ENABLE=false \
  --env=RUSTFS_OBS_LOG_DIRECTORY= --env=RUSTFS_VOLUMES=/data --env=RUSTFS_BOOTSTRAP_ENDPOINT=http://127.0.0.1:9000 \
  --env=RUSTFS_BUCKET=synapse-media --volume=unset-local-synapse-media:/data \
  "$(mount "$secrets/chat_rustfs_access_key" /run/secrets/rustfs_access_key)" \
  "$(mount "$secrets/chat_rustfs_secret_key" /run/secrets/rustfs_secret_key)" \
  "$(mount "$PWD/$rustfs/bootstrap/buckets.json" /etc/rustfs/bootstrap/buckets.json)" \
  "$(mount "$PWD/$rustfs/bootstrap/public-access-block.json" /etc/rustfs/bootstrap/public-access-block.json)" \
  "$(mount "$PWD/$rustfs/healthcheck.sh" /usr/local/bin/rustfs-healthcheck)" \
  --health-cmd=/usr/local/bin/rustfs-healthcheck --health-interval=5s --health-timeout=5s --health-retries=10 \
  "$rustfs_image" > /dev/null
docker network connect --alias=rustfs unset-local_media-delete unset-local-chat-rustfs-1
docker start unset-local-chat-rustfs-1 > /dev/null
healthy unset-local-chat-rustfs-1

# Synapse's key to the bucket and the API's delete-only one (deploy/services/synapse media-account.sh), run once.
synapse=deploy/services/synapse
docker run --rm "${hardened[@]}" --tmpfs=/tmp --network=unset-local_synapse-media --entrypoint=/bin/sh \
  "$(mount "$secrets/chat_rustfs_access_key" /run/secrets/rustfs_access_key)" \
  "$(mount "$secrets/chat_rustfs_secret_key" /run/secrets/rustfs_secret_key)" \
  "$(mount "$secrets/synapse_media_access_key" /run/secrets/synapse_media_access_key)" \
  "$(mount "$secrets/synapse_media_secret_key" /run/secrets/synapse_media_secret_key)" \
  "$(mount "$secrets/synapse_media_deleter_access_key" /run/secrets/synapse_media_deleter_access_key)" \
  "$(mount "$secrets/synapse_media_deleter_secret_key" /run/secrets/synapse_media_deleter_secret_key)" \
  "$(mount "$PWD/$synapse/media-account.sh" /etc/synapse/media-account.sh)" \
  "$(mount "$PWD/$synapse/media-policy.json" /etc/synapse/media-policy.json)" \
  "$(mount "$PWD/$synapse/media-deleter-policy.json" /etc/synapse/media-deleter-policy.json)" \
  "$rustfs_image" /etc/synapse/media-account.sh

replace unset-local-synapse-1
docker create --name unset-local-synapse-1 --restart=unless-stopped "${hardened[@]}" \
  --tmpfs=/tmp:size=256m --tmpfs=/data/media:size=1g,uid=991,gid=991,mode=0700 \
  --env=AWS_SHARED_CREDENTIALS_FILE=/run/secrets/synapse_media_credentials --env=AWS_CONFIG_FILE=/dev/null \
  --env=AWS_EC2_METADATA_DISABLED=true \
  --network=unset-local_chat --network-alias=synapse \
  "$(mount "$PWD/deploy/services/synapse/homeserver.yaml" /config/homeserver.yaml)" \
  "$(mount "$PWD/deploy/services/synapse/log.yaml" /config/log.yaml)" \
  "$(mount "$PWD/$here/chat-synapse.yaml" /config/environment.yaml)" \
  "$(mount "$secrets/chat_ticket_public_key" /config/chat_ticket_public_key)" \
  "$(mount "$secrets/chat_door_public_key" /config/chat_door_public_key)" \
  "$(mount "$secrets/chat_erase_public_key" /config/chat_erase_public_key)" \
  "$(mount "$secrets/synapse_signing_key" /run/secrets/synapse_signing_key)" \
  "$(mount "$secrets/synapse_macaroon_secret_key" /run/secrets/synapse_macaroon_secret_key)" \
  "$(mount "$secrets/synapse_form_secret" /run/secrets/synapse_form_secret)" \
  "$(mount "$secrets/synapse_database.yaml" /run/secrets/synapse_database.yaml)" \
  "$(mount "$secrets/synapse_media_credentials" /run/secrets/synapse_media_credentials)" \
  "unset-synapse:$tag" -c /config/homeserver.yaml -c /config/environment.yaml -c /run/secrets/synapse_database.yaml > /dev/null
docker network connect unset-local_synapse-db unset-local-synapse-1
docker network connect unset-local_synapse-media unset-local-synapse-1
docker start unset-local-synapse-1 > /dev/null
healthy unset-local-synapse-1

# On the API's network (https://backend:8080, mutual TLS) and Postgres's, and at 10.250.39.19 on unset-local_chat.
replace unset-local-chat-door-1
docker create --name unset-local-chat-door-1 --restart=unless-stopped --tmpfs=/tmp "${hardened[@]}" \
  --network=unset-local_chat --ip=10.250.39.19 --network-alias=chat-door \
  --env=NODE_ENV=production --env=UNSET_ENV=dev --env=UNSET_SERVICE=chat-door --env=UNSET_COMMIT="$(git rev-parse HEAD)" \
  --env=LISTEN_PORT=8080 --env=PUBLIC_ORIGIN=http://chat.localhost:3010 --env=WEB_ORIGIN=http://localhost:3000 \
  --env=CHAT_SERVER_NAME=chat.localhost --env=COUNT_HOST=10.250.39.19 --env=COUNT_PORT=8090 \
  --env=CHAT_SERVER_URL=http://synapse:8008 --env=API_URL=https://backend:8080 \
  --env=CHAT_TICKET_PUBLIC_KEY="$(cat "$secrets/chat_ticket_public_key")" \
  --env=DOOR_SIGNING_KEY_FILE=/run/secrets/chat_door_signing_key \
  --env=SEAL_KEYRING_FILE=/run/secrets/chat_door_seal_keyring \
  --env=INTERNAL_TLS_CERT_FILE=/run/secrets/chat_door_tls_cert \
  --env=INTERNAL_TLS_KEY_FILE=/run/secrets/chat_door_tls_key --env=API_CA_FILE=/run/secrets/api_ca \
  --env=PG_HOST=postgres --env=PG_DATABASE=unset --env=PG_SSLMODE=disable --env=PG_USER=door \
  --env=PG_PASSWORD_FILE=/run/secrets/pg_door_password \
  "$(mount "$secrets/chat_door_signing_key" /run/secrets/chat_door_signing_key)" \
  "$(mount "$secrets/chat_door_seal_keyring" /run/secrets/chat_door_seal_keyring)" \
  "$(mount "$secrets/chat_door.crt" /run/secrets/chat_door_tls_cert)" \
  "$(mount "$secrets/chat_door.key" /run/secrets/chat_door_tls_key)" \
  "$(mount "$worker/web-trust.crt" /run/secrets/api_ca)" \
  "$(mount "$secrets/pg_door_password" /run/secrets/pg_door_password)" \
  "unset-chat-door:$tag" > /dev/null
docker network connect unset-local_internal unset-local-chat-door-1
docker network connect unset-local_data unset-local-chat-door-1
docker start unset-local-chat-door-1 > /dev/null
healthy unset-local-chat-door-1

replace unset-local-chat-edge-1
docker create --name unset-local-chat-edge-1 --restart=unless-stopped --user=65534:65534 "${hardened[@]}" \
  --network=unset-local_published --publish=127.0.0.1:3010:3010 \
  "$(mount "$PWD/$here/traefik/chat.yaml" /etc/traefik/dynamic/chat.yaml)" \
  "$(mount "$PWD/$here/traefik/chat-matrix.yaml" /etc/traefik/dynamic/chat-matrix.yaml)" \
  traefik@sha256:8301d6f60957a422f98918aacf2b01482abde3e74ead3719aabdb7c64045fe28 \
  traefik --entrypoints.web.address=:3010 --providers.file.directory=/etc/traefik/dynamic --log.level=WARN \
  --global.checknewversion=false --global.sendanonymoususage=false > /dev/null
docker network connect unset-local_chat unset-local-chat-edge-1
docker start unset-local-chat-edge-1 > /dev/null
curl -fsS --retry 10 --retry-delay 1 --retry-all-errors http://127.0.0.1:3010/_matrix/client/versions > /dev/null
echo "Chat runs $tag on http://chat.localhost:3010; now run swap-app.sh so web and the API use it"
