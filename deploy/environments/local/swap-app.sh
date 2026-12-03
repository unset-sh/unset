#!/usr/bin/env bash
# Rebuilds unset-local's API (backend) and web from this checkout's HEAD and swaps them in, the way they run today
# (flags read from `docker inspect` on 2026-12-02). Postgres, Tap, the indexer and the image worker keep running.
# Web is http://localhost:3000, a domain a passkey can use; 127.0.0.1:3000 forwards there, and atproto's loopback OAuth
# calls back on it (apps/web/src/lib/server/http/config.ts loopbackAlias).
# Each old container is stopped and kept as <name>-before-<new tag>, so a swap can be undone by hand:
#   docker rm -f unset-local-backend-1 && docker rename unset-local-backend-1-before-<tag> unset-local-backend-1 &&
#   docker start unset-local-backend-1   (the same for web)
# With --migrate, the migrations run first as unset-local-migrate-<tag>, and nothing is swapped if they fail.
# The API also reaches SearXNG (the `local` project's searxng on network local_search) for web search.
# Chat (http://chat.localhost:3010) runs beside it from chat-up.sh, which must run first: it makes the chat keys and
# networks unset-local_chat, where the API reaches Synapse and the door's count port, and unset-local_media-delete, where it
# deletes a member's files in Synapse's RustFS with its delete-only key.
#
# Secrets are only bind-mounted, read-only, from the paths below; this script never reads, prints or copies them. It
# reads one public key, the chat door's, which the API takes as a plain setting.
# Override a path with its variable, e.g. UNSET_SECRETS=/elsewhere deploy/environments/local/swap-app.sh.
set -euo pipefail

migrate=false
for arg in "$@"; do
  case $arg in
    --migrate) migrate=true ;;
    *) echo "usage: $0 [--migrate]" >&2 && exit 2 ;;
  esac
done

cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
if [[ -n $(git status --porcelain --untracked-files=no) ]]; then
  echo "Commit first: the image is tagged with HEAD, so uncommitted changes would hide under its name." >&2
  exit 1
fi
commit=$(git rev-parse HEAD)
tag=$(git rev-parse --short=7 HEAD)

secrets=${UNSET_SECRETS:-$HOME/.unset/local}
worker=${UNSET_WORKER_SECRETS:-$HOME/.unset/local-worker}
stack=${UNSET_STACK_SECRETS:-$HOME/Documents/unset-sh-staging-review/deploy/environments/local/secrets}
pds_ca=${UNSET_PDS_CA:-$HOME/ponytail/work/pdstest/secrets/pds-ca.crt}

# Every host file must exist before anything changes; only that is checked, never its content.
for file in "$secrets"/{pg_migrator_password,pg_backend_password,pg_backend_auth_password,pg_door_password} \
  "$secrets"/{pg_indexer_password,better_auth_secret,seal_keyring,backend_client_ca.crt,web.crt,web.key} \
  "$secrets"/{chat_ticket_signing_key,chat_erase_signing_key,chat_door_public_key} \
  "$secrets"/{synapse_media_deleter_access_key,synapse_media_deleter_secret_key} \
  "$worker"/{backend.crt,backend.key,worker-ca.crt,web-trust.crt} "$stack"/{openfga-key,valkey-password} "$pds_ca"; do
  [[ -r $file ]] || { echo "Missing secret file: $file" >&2 && exit 1; }
done
for network in unset-local_internal unset-local_data unset-local_egress unset-local_images unset-local_published \
  pdstest_pds local_search unset-local_chat unset-local_media-delete; do
  docker network inspect "$network" > /dev/null 2>&1 || { echo "Missing network $network: is its stack up?" >&2 && exit 1; }
done
mount() { printf -- "--volume=%s:/run/secrets/%s:ro" "$1" "$2"; }
# Confirmation codes go to Mailpit (deploy/services/mailpit, inbox on 127.0.0.1:8025) when its network is up; without
# it the API answers `mail_unavailable` for email codes. The URL is no secret, but the API reads it from a file.
mail=()
if docker network inspect unset-local_mail > /dev/null 2>&1; then
  [[ -r $secrets/mail_smtp_url ]] || printf 'smtp://mailpit:1025\n' > "$secrets/mail_smtp_url"
  mail=(--env=MAIL_SMTP_URL_FILE=/run/secrets/mail_smtp_url "--env=MAIL_FROM=Unset <codes@local.unset.sh>"
    "$(mount "$secrets/mail_smtp_url" mail_smtp_url)")
fi

# What every app container shares: no writable image, no added privileges. The images set the user (65532), the
# entrypoint (bun), the working folder and the health check (apps/api/Dockerfile, apps/web/Dockerfile).
hardened=(--read-only --cap-drop=ALL --security-opt=no-new-privileges
  --env=NODE_ENV=production --env=UNSET_ENV=dev --env=UNSET_COMMIT="$commit")
pg=(--env=PG_HOST=postgres --env=PG_DATABASE=unset --env=PG_SSLMODE=disable)

echo "Building unset-api:$tag and unset-web:$tag"
docker build --quiet -f apps/api/Dockerfile -t "unset-api:$tag" .
docker build --quiet -f apps/web/Dockerfile -t "unset-web:$tag" .

if $migrate; then
  echo "Migrating"
  docker run --name "unset-local-migrate-$tag" --network=unset-local_data "${hardened[@]}" "${pg[@]}" \
    --env=PG_USER=migrator --env=PG_PASSWORD_FILE=/run/secrets/pg_migrator_password \
    "$(mount "$secrets/pg_migrator_password" pg_migrator_password)" \
    "$(mount "$secrets/pg_backend_password" pg_backend_password)" \
    "$(mount "$secrets/pg_backend_auth_password" pg_backend_auth_password)" \
    "$(mount "$secrets/pg_door_password" pg_door_password)" \
    "$(mount "$secrets/pg_indexer_password" pg_indexer_password)" \
    "unset-api:$tag" src/adapters/postgres/migrate-cli.ts
fi

# Stops <name> and keeps it as <name>-before-<tag> (with the time added if that name is taken by an earlier try).
retire() {
  local name=$1 kept="$1-before-$tag"
  docker container inspect "$name" > /dev/null 2>&1 || return 0
  docker container inspect "$kept" > /dev/null 2>&1 && kept="$kept-$(date +%s)"
  docker stop "$name" > /dev/null
  docker rename "$name" "$kept"
  echo "Kept the old $name as $kept"
}

# Waits for the container's health check, so a broken image is seen here and not by the next tester.
healthy() {
  for _ in $(seq 60); do
    case $(docker inspect --format '{{.State.Health.Status}}' "$1") in
      healthy) echo "$1 is healthy" && return 0 ;;
      unhealthy) break ;;
    esac
    sleep 1
  done
  echo "$1 did not become healthy; see docker logs $1, and the undo steps at the top of this script." >&2
  exit 1
}

retire unset-local-backend-1
docker create --name unset-local-backend-1 --restart=unless-stopped --tmpfs=/tmp \
  --network=unset-local_internal --network-alias=backend "${hardened[@]}" "${pg[@]}" \
  --env=UNSET_SERVICE=backend --env=LISTEN_PORT=8080 --env=WEB_ORIGIN=http://localhost:3000 \
  --env=PG_USER=backend --env=PG_POOL_MAX=5 \
  --env=PG_PASSWORD_FILE=/run/secrets/pg_backend_password \
  --env=PG_AUTH_PASSWORD_FILE=/run/secrets/pg_backend_auth_password \
  --env=VALKEY_URL=redis://valkey:6379 --env=VALKEY_PASSWORD_FILE=/run/secrets/valkey_password \
  --env=OPENFGA_URL=http://openfga:8080 --env=OPENFGA_KEY_FILE=/run/secrets/openfga_key \
  --env=OPENFGA_STORE_ID=01M8HE14M0EPRP2WGAQC68QWJQ --env=OPENFGA_MODEL_ID=01M8WH68KZ6QXNWFAHRSA22VP4 \
  --env=OPENFGA_TIMEOUT_MS=2000 \
  --env=INTERNAL_TLS_CERT_FILE=/run/secrets/backend_tls_cert --env=INTERNAL_TLS_KEY_FILE=/run/secrets/backend_tls_key \
  --env=INTERNAL_TLS_CLIENT_CA_FILE=/run/secrets/backend_tls_client_ca \
  --env=SEAL_KEYRING_FILE=/run/secrets/seal_keyring --env=BETTER_AUTH_SECRET_FILE=/run/secrets/better_auth_secret \
  --env=IMAGE_WORKER_URL=https://image-worker:8090 --env=IMAGE_WORKER_CA_FILE=/run/secrets/image_worker_ca \
  --env=PLC_URL=https://plc.local.unset.sh/ --env=NODE_EXTRA_CA_CERTS=/run/secrets/pds_ca_cert \
  --env=INTERNAL_HOSTS=pds.local.unset.sh,plc.local.unset.sh,tester-01.pds.local.unset.sh,tester-02.pds.local.unset.sh,tester-03.pds.local.unset.sh,tester-04.pds.local.unset.sh,tester-05.pds.local.unset.sh \
  --env=SEARXNG_URL=http://searxng:8080 \
  "${mail[@]}" \
  --env=MODERATION_SERVICE_DID=did:plc:4ngex5buz33z3wmgznkempms \
  --env=CHAT_SERVER_URL=http://synapse:8008 --env=CHAT_DOOR_COUNT_URL=http://10.250.39.19:8090 \
  --env=CHAT_TICKET_SIGNING_KEY_FILE=/run/secrets/chat_ticket_signing_key \
  --env=CHAT_ERASE_SIGNING_KEY_FILE=/run/secrets/chat_erase_signing_key \
  --env=CHAT_DOOR_PUBLIC_KEY="$(cat "$secrets/chat_door_public_key")" \
  --env=CHAT_MEDIA_URL=http://rustfs:9000 \
  --env=CHAT_MEDIA_ACCESS_KEY_FILE=/run/secrets/synapse_media_deleter_access_key \
  --env=CHAT_MEDIA_SECRET_KEY_FILE=/run/secrets/synapse_media_deleter_secret_key \
  "$(mount "$secrets/synapse_media_deleter_access_key" synapse_media_deleter_access_key)" \
  "$(mount "$secrets/synapse_media_deleter_secret_key" synapse_media_deleter_secret_key)" \
  "$(mount "$secrets/pg_backend_password" pg_backend_password)" \
  "$(mount "$secrets/pg_backend_auth_password" pg_backend_auth_password)" \
  "$(mount "$secrets/better_auth_secret" better_auth_secret)" \
  "$(mount "$secrets/seal_keyring" seal_keyring)" \
  "$(mount "$secrets/backend_client_ca.crt" backend_tls_client_ca)" \
  "$(mount "$secrets/chat_ticket_signing_key" chat_ticket_signing_key)" \
  "$(mount "$secrets/chat_erase_signing_key" chat_erase_signing_key)" \
  "$(mount "$worker/backend.crt" backend_tls_cert)" \
  "$(mount "$worker/backend.key" backend_tls_key)" \
  "$(mount "$worker/worker-ca.crt" image_worker_ca)" \
  "$(mount "$stack/openfga-key" openfga_key)" \
  "$(mount "$stack/valkey-password" valkey_password)" \
  "$(mount "$pds_ca" pds_ca_cert)" \
  "unset-api:$tag" > /dev/null
for network in unset-local_data unset-local_egress unset-local_images pdstest_pds local_search unset-local_chat \
  unset-local_media-delete; do
  docker network connect "$network" unset-local-backend-1
done
[[ ${#mail[@]} -eq 0 ]] || docker network connect unset-local_mail unset-local-backend-1
docker start unset-local-backend-1 > /dev/null
healthy unset-local-backend-1

retire unset-local-web-1
docker create --name unset-local-web-1 --restart=unless-stopped --tmpfs=/tmp \
  --network=unset-local_internal --publish=127.0.0.1:3000:3000 "${hardened[@]}" \
  --env=UNSET_SERVICE=web --env=LISTEN_HOST=0.0.0.0 --env=LISTEN_PORT=3000 \
  --env=PUBLIC_ORIGIN=http://localhost:3000 --env=HTTP_ALLOWED_HOSTS=localhost,127.0.0.1 --env=TRUSTED_PROXY_MODE=socket \
  --env=BACKEND_URL=https://backend:8080 --env=BACKEND_TLS_CERT_FILE=/run/secrets/web_tls_cert \
  --env=BACKEND_TLS_KEY_FILE=/run/secrets/web_tls_key --env=BACKEND_TLS_CA_FILE=/run/secrets/web_tls_ca \
  --env=CHAT_ORIGIN=http://chat.localhost:3010 \
  "$(mount "$secrets/web.crt" web_tls_cert)" \
  "$(mount "$secrets/web.key" web_tls_key)" \
  "$(mount "$worker/web-trust.crt" web_tls_ca)" \
  "unset-web:$tag" > /dev/null
docker network connect unset-local_published unset-local-web-1
docker start unset-local-web-1 > /dev/null
healthy unset-local-web-1
echo "unset-local runs $tag on http://localhost:3000"
