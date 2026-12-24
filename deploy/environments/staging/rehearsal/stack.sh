#!/usr/bin/env bash
# Steps 7 to 15 of the staging move, then the way back, on staging's own Compose file (README.md): from the release
# staging runs to this one, for the services whose containers, networks or data change. No chat, no Ozone, no plugin and
# no browser: product.sh has those.
set -euo pipefail
# shellcheck source-path=SCRIPTDIR source=common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
project=unset-staging
both=(postgres valkey valkey-queue rustfs plugin-store-account migrate api web image-worker indexer pds plc-db plc-directory tap-data-owner tap)
kept=(postgres valkey valkey-queue rustfs api web image-worker indexer pds plc-db plc-directory tap)

# compose <old|new> <docker compose arguments>...
compose() {
  local release=$1 from=$root
  shift
  [[ $release == new ]] || from=$old
  RELEASE=$release UNSET_COMMIT=$(git -C "$from" rev-parse HEAD) docker compose --project-directory "$from" \
    --env-file "$work/compose.env" -f "$from/deploy/environments/staging/compose.coolify.yaml" \
    -f "$staging/rehearsal/stack.yaml" -f "$staging/rehearsal/stack.$release.yaml" "$@"
}
in_unset() { docker exec -i "$(containers "$project" postgres)" psql -X -q -At -v ON_ERROR_STOP=1 -U postgres -d unset "$@"; }
address() { docker inspect -f "{{(index .NetworkSettings.Networks \"${project}_$2\").IPAddress}}" "$(containers "$project" "$1")"; }
queue() {
  docker exec -e REDISCLI_AUTH="$(cat "$work/secrets/valkey-queue-api-password")" "$(containers "$project" valkey-queue)" \
    valkey-cli --no-auth-warning --user api "$@"
}
# What has to be there after the restore as it was before the reset.
counts() {
  in_unset -c 'SELECT (SELECT count(*) FROM auth."user"), (SELECT count(*) FROM auth.session),
    (SELECT count(*) FROM app.oauth_session), (SELECT count(*) FROM app.chat_account), (SELECT count(*) FROM appview.record),
    (SELECT count(*) FROM drizzle.__drizzle_migrations)'
}
# settled <service>...: each runs, and is healthy if it says so. Three minutes, then its state and last lines.
settled() {
  local service id state deadline=$((SECONDS + 180))
  for service in "$@"; do
    while :; do
      id=$(containers "$project" "$service" -a)
      state=$(docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}healthy{{end}}' "$id")
      [[ $state != "running healthy" ]] || break
      if [[ $SECONDS -ge $deadline ]]; then
        docker logs --tail 40 "$id" >&2
        fail "$service is $state"
      fi
      sleep 2
    done
  done
}
is() { [[ $2 == "$3" ]] || fail "$1: $2, not $3"; echo "ok  $1"; }

prepare() {
  "$old/deploy/environments/chatbrowser/new-secrets.sh"
  mkdir -p "$work/secrets"
  cp "$old"/deploy/environments/chatbrowser/secrets/* "$work/secrets/"
  "$staging/rehearsal/stack-secrets.sh" "$work/secrets"
  local name zeros
  zeros=$(printf '0%.0s' {1..64})
  {
    echo "STAGING_SECRETS_DIR=$work/secrets"
    echo "ACME_EMAIL=nobody@rehearsal.test"
    # Compose asks for them all; stack.yaml names the images that run.
    for name in API WEB CHAT_DOOR SYNAPSE IMAGE_WORKER INDEXER PERSONAS; do echo "${name}_IMAGE_DIGEST=$zeros"; done
    for name in ticket door; do echo "CHAT_${name^^}_PUBLIC_KEY=$(cat "$work/secrets/chat-$name-public-key")"; done
    echo "PLUGIN_WORKER_PUBLIC_KEY=$(cat "$work/secrets/plugin-worker-public-key")"
  } > "$work/compose.env"
  docker network create unset-staging-connector > /dev/null
  grep -E '^(pg (unset|openfga|plc)|files (pds|rustfs)) ' "$old/deploy/environments/staging/backup/targets" > "$work/targets"
  is "databases and volumes to back up" "$(wc -l < "$work/targets")" 5
}

start_old() { compose old up -d "${both[@]}" openfga graph-worker plugin-worker; }
bring_up_old() {
  compose old up -d --wait openfga
  local store
  store=$(compose old --profile bootstrap run --rm -T openfga-store)
  echo "OPENFGA_STORE_ID=$store" >> "$work/compose.env"
  echo "OPENFGA_MODEL_ID=$(compose old --profile bootstrap run --rm -T -e FGA_STORE_ID="$store" openfga-model)" >> "$work/compose.env"
  start_old
  settled "${kept[@]}" openfga graph-worker plugin-worker
}

fill() {
  SPACES_PDS=http://$(address pds pds):2583 SPACES_PLC=http://$(address plc-directory plc):2582 \
    SPACES_HANDLE_DOMAIN=.rehearsal.test SPACES_ADMIN_PASSWORD=$(cat "$work/secrets/pds-admin-password") \
    bun "$root/apps/api/src/libs/atproto/rehearsal-members.check.ts" > "$work/members.sql"
  in_unset < "$work/members.sql"
  # Two who never set chat up, to leave later: deleting anybody else needs the chat server, which is not here.
  in_unset -c "DELETE FROM app.chat_account WHERE did IN (SELECT did FROM app.chat_account ORDER BY did LIMIT 2)
    RETURNING did" > "$work/leavers"
  is "the queue takes a value" "$(queue SET rehearsal kept)" OK
}

check_new() {
  local service
  settled "${kept[@]}" smokescreen-tap
  for service in openfga graph-worker plugin-worker; do is "$service is gone" "$(containers "$project" "$service" -a)" ""; done
  is "network images" "$(docker network inspect -f '{{.Internal}} {{index .Options "com.docker.network.bridge.gateway_mode_ipv4"}}' "${project}_images")" "true isolated"
  is "network tap-egress is internal" "$(docker network inspect -f '{{.Internal}}' "${project}_tap-egress")" true
  is "the new Valkey reads the old one's file" "$(queue GET rehearsal)" kept
  is "migrations" "$(in_unset -c 'SELECT count(*) FROM drizzle.__drizzle_migrations')" \
    "$(find "$root/packages/db/migrations" -mindepth 1 -maxdepth 1 -type d | wc -l)"
  is "members" "$(in_unset -c 'SELECT count(*) FROM auth."user"')" 0
  is "chat accounts" "$(in_unset -c 'SELECT count(*) FROM app.chat_account')" 18
  local proxy tap
  proxy=$(docker inspect -f '{{.State.StartedAt}}' "$(containers "$project" smokescreen-tap)")
  tap=$(docker inspect -f '{{.State.StartedAt}}' "$(containers "$project" tap)")
  [[ $proxy < $tap ]] || fail "tap started before smokescreen-tap"
  echo "ok  smokescreen-tap started before tap"
}

build "$old" old api web image-worker indexer
build "$root" new api web image-worker
prepare
store "$project" "$work/targets"
bring_up_old
mark "$project"
fill
before=$(counts)

note "**There**"
timed "9. Stop everything but the stores" only "$project" stores
timed "9. Backup" backup
timed "9. Drill" drill
timed "13. Reset, killed half way and run again" reset "$project"
timed "14. Remove what goes" discard "$project" graph-worker plugin-worker openfga openfga-migrate api web indexer image-worker tap
docker network rm "${project}_images" "${project}_tap-egress" > /dev/null
timed "15. Start the new release" compose new up -d "${both[@]}" smokescreen-tap
timed "15. Until all is healthy" check_new
# Two leave after the backup: one is deleted, one has asked for it and waits.
in_unset -c "INSERT INTO app.erased_member (did) VALUES ('$(sed -n 1p "$work/leavers")');
  INSERT INTO app.erasure_pending (did, next_at) VALUES ('$(sed -n 2p "$work/leavers")', now() + interval '1 hour')"

note "**Back**"
timed "Close the new release" only "$project" databases
timed "Restore, killed half way and run again" restore "$project"
# Before the old release starts: it ends the made-up sessions, whose sealed sign-ins it cannot open.
is "what the backup held" "$(counts)" "$before"
discard "$project" api web indexer image-worker tap smokescreen-tap
docker network rm "${project}_images" "${project}_tap-egress" > /dev/null
timed "Start the old release" start_old
timed "Until all is healthy" settled "${kept[@]}" openfga graph-worker plugin-worker
timed "Until both are deleted again" finish "$project"
is "members left" "$(in_unset -c 'SELECT count(*) FROM auth."user"')" 18
is "chat accounts left" "$(in_unset -c 'SELECT count(*) FROM app.chat_account')" 18
is "the queue starts empty" "$(queue GET rehearsal)" ""
