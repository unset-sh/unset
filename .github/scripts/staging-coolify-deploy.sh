#!/usr/bin/env bash
# Pins the source commit and four image digests in the Coolify app, triggers its deploy and waits.
# Inputs (env): COOLIFY_URL, COOLIFY_TOKEN, APP_UUID, SHA, API, WEB, CHAT_DOOR, SYNAPSE (digests as 64 hex, no prefix).
set -euo pipefail
api_call() { # <method> <path> [json body] -> body in $out, status in $code
  local args=(-sS -o "$RUNNER_TEMP/coolify.json" -w '%{http_code}' -X "$1"
    -H "Authorization: Bearer $COOLIFY_TOKEN" -H 'Accept: application/json')
  if [ -n "${3:-}" ]; then args+=(-H 'Content-Type: application/json' --data "$3"); fi
  code="$(curl "${args[@]}" "$COOLIFY_URL/api/v1$2")"
  out="$(cat "$RUNNER_TEMP/coolify.json")"
}
fail() { echo "::error::$1 (HTTP $code): $(jq -r '.message // empty' <<<"$out")"; exit 1; }

# The web image's SvelteKit build version (build/client/_app/version.json, a build-time stamp the site already serves
# for its update check), read from the image before deploying: after the deploy, staging must serve this very build.
container="$(docker create --pull always "ghcr.io/unset-sh/staging/web@sha256:$WEB")"
expected="$(docker cp "$container:/app/build/client/_app/version.json" - | tar -xO | jq -r '.version // empty')"
docker rm "$container" > /dev/null
[ -n "$expected" ] || { echo "::error::The web image at $WEB has no _app/version.json."; exit 1; }

body="$(jq -n --arg c "$SHA" '{git_commit_sha:$c}')"
api_call PATCH "/applications/$APP_UUID" "$body"
[ "${code:0:1}" = 2 ] || fail "Coolify refused the source commit update"

body="$(jq -n --arg c "$SHA" --arg a "$API" --arg w "$WEB" --arg d "$CHAT_DOOR" --arg s "$SYNAPSE" \
  '{data: [{key:"UNSET_COMMIT",value:$c},{key:"API_IMAGE_DIGEST",value:$a},{key:"WEB_IMAGE_DIGEST",value:$w},
    {key:"CHAT_DOOR_IMAGE_DIGEST",value:$d},{key:"SYNAPSE_IMAGE_DIGEST",value:$s}]}')"
api_call PATCH "/applications/$APP_UUID/envs/bulk" "$body"
[ "${code:0:1}" = 2 ] || fail "Coolify refused the env update"

api_call POST "/deploy?uuid=$APP_UUID&force=false"
[ "${code:0:1}" = 2 ] || fail "Coolify refused the deploy"
id="$(jq -r '.deployments[0].deployment_uuid // empty' <<<"$out")"
[ -n "$id" ] || fail "Coolify returned no deployment id"
echo "Coolify deployment \`$id\`" >> "$GITHUB_STEP_SUMMARY"

for _ in $(seq 1 240); do # up to 40 minutes
  api_call GET "/deployments/$id"
  status="$(jq -r '.status // "unknown"' <<<"$out")"
  echo "status: $status"
  case "$status" in
    finished) break ;;
    failed|error|cancelled*) echo "::error::Coolify deployment $id ended as $status. See its logs in Coolify."; exit 1 ;;
  esac
  sleep 10
done
[ "${status:-}" = finished ] || { echo "::error::Timed out waiting for Coolify deployment $id."; exit 1; }
# Coolify's "finished" does not mean the services are healthy: staging must answer /health and serve the web build
# just deployed. Public /health names no commit (apps/web src/lib/server/http/health.ts), so the build version stands in.
live="" healthy=""
for _ in $(seq 1 18); do # up to 3 minutes
  healthy="$(curl -fsS -m 10 https://staging.unset.sh/health | jq -r '.status // empty')" || healthy=""
  live="$(curl -fsS -m 10 https://staging.unset.sh/_app/version.json | jq -r '.version // empty')" || live=""
  [ "$healthy" = ok ] && [ "$live" = "$expected" ] && break
  sleep 10
done
[ "$healthy" = ok ] || { echo "::error::Deployment $id finished but staging /health answers '${healthy:-nothing}', not ok."; exit 1; }
[ "$live" = "$expected" ] || {
  echo "::error::Deployment $id finished but staging serves web build '${live:-none}', not $expected (image $WEB)."
  exit 1
}
echo "Deployment finished; staging serves $SHA (web build $expected)." >> "$GITHUB_STEP_SUMMARY"
