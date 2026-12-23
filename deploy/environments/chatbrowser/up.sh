#!/usr/bin/env bash
# Brings the chat browser test's stack up (compose.yaml): secrets, the five images from this checkout and the
# PDS's lexicon account on first start. Prints no secret. Stop with `docker compose -p chatbrowser down` (keeps volumes).
# CHATBROWSER_BUILD=0 builds nothing and starts the images already tagged; full-stack.yml tags the published ones.
set -euo pipefail
cd "$(dirname "$0")"
root=$(git rev-parse --show-toplevel)
./new-secrets.sh
export UNSET_COMMIT
UNSET_COMMIT=$(git rev-parse HEAD)

if [ "${CHATBROWSER_BUILD:-1}" != 0 ]; then
  docker build -q -f "$root/apps/api/Dockerfile" -t unset-chatbrowser-api:dev "$root" >/dev/null
  docker build -q -f "$root/apps/web/Dockerfile" -t unset-chatbrowser-web:dev "$root" >/dev/null
  docker build -q -f "$root/apps/chat-door/Dockerfile" -t unset-chatbrowser-door:dev "$root" >/dev/null
  docker build -q -f "$root/apps/image-worker/Dockerfile" -t unset-chatbrowser-image-worker:dev "$root" >/dev/null
  docker build -q -t unset-chatbrowser-synapse:dev "$root/apps/chat-server-policy" >/dev/null
fi

touch secrets/lexicon.env

docker compose up -d --wait

if ! grep -q PDS_LEXICON_AUTHORITY_DID secrets/lexicon.env; then
  docker compose run --rm -T pds-setup > secrets/lexicon.env
  docker compose up -d --wait pds
fi
echo "chatbrowser is up on 127.0.0.1:8446"
