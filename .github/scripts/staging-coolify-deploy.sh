#!/usr/bin/env bash
# Pins the source commit and the image digests in the Coolify app, triggers its deploy and waits.
# Inputs (env): COOLIFY_URL, COOLIFY_TOKEN, APP_UUID, SHA, API, WEB, CHAT_DOOR, SYNAPSE, IMAGE_WORKER, INDEXER, PERSONAS (digests as 64 hex, no prefix),
# WEB_VERSION (the web image's _app/version.json version).
set -euo pipefail
api_call() { # <method> <path> [json body] -> body in $out, status in $code
  local args=(-sS -o "$RUNNER_TEMP/coolify.json" -w '%{http_code}' -X "$1"
    -H "Authorization: Bearer $COOLIFY_TOKEN" -H 'Accept: application/json')
  if [ -n "${3:-}" ]; then args+=(-H 'Content-Type: application/json' --data "$3"); fi
  code="$(curl "${args[@]}" "$COOLIFY_URL/api/v1$2")"
  out="$(cat "$RUNNER_TEMP/coolify.json")"
}
fail() { echo "::error::$1 (HTTP $code): $(jq -r '.message // empty' <<<"$out")"; exit 1; }

expected="${WEB_VERSION:?the web build version, read from the image by the attestation step}"

# What Coolify holds now, as the Deploy to Staging inputs that would put it back.
api_call GET "/applications/$APP_UUID"
[ "${code:0:1}" = 2 ] || fail "Coolify refused to read the application"
previous="$(jq -r '.git_commit_sha // empty | select(test("^[0-9a-f]{40}$"))' <<<"$out")"
api_call GET "/applications/$APP_UUID/envs"
[ "${code:0:1}" = 2 ] || fail "Coolify refused to read the env"
digests="$(jq -r 'if type != "array" then "unreadable" else [.[] | select((.is_preview // false) | not) | select(.key | strings | endswith("_IMAGE_DIGEST"))
  | "\(.key | sub("_IMAGE_DIGEST$"; "") | ascii_downcase)_digest=\((.value | strings | select(test("^(sha256:)?[0-9a-f]{64}$")) | "sha256:" + ltrimstr("sha256:")) // "unknown")"] | sort | join(" ") end' <<<"$out")"
# Postgres decides permissions. A release that still has OpenFGA must not let that decide: it missed every change since it left.
mode="$(jq -r '[.[] | select((.is_preview // false) | not) | select(.key == "AUTHZ_MODE") | .value // "unreadable"] | map(select(. != "" and . != "postgres")) | first // empty' <<<"$out")"
[ -z "$mode" ] || { echo "::error::Coolify sets AUTHZ_MODE to $mode. Remove it: only Postgres may decide permissions (deploy/environments/staging/README.md)."; exit 1; }
echo "Rollback to what Coolify held before this deploy: run Deploy to Staging with \`ref=${previous:-unknown} ${digests:-}\`. That puts back the app only, not the database or Tap: read \"Going back to an older image\" in deploy/environments/staging/README.md first." >> "$GITHUB_STEP_SUMMARY"

body="$(jq -n --arg c "$SHA" '{git_commit_sha:$c}')"
api_call PATCH "/applications/$APP_UUID" "$body"
[ "${code:0:1}" = 2 ] || fail "Coolify refused the source commit update"

body="$(jq -n --arg c "$SHA" --arg a "$API" --arg w "$WEB" --arg d "$CHAT_DOOR" --arg s "$SYNAPSE" --arg i "$IMAGE_WORKER" --arg x "$INDEXER" --arg p "$PERSONAS" \
  '{data: [{key:"UNSET_COMMIT",value:$c},{key:"API_IMAGE_DIGEST",value:$a},{key:"WEB_IMAGE_DIGEST",value:$w},
    {key:"CHAT_DOOR_IMAGE_DIGEST",value:$d},{key:"SYNAPSE_IMAGE_DIGEST",value:$s},
    {key:"IMAGE_WORKER_IMAGE_DIGEST",value:$i},{key:"INDEXER_IMAGE_DIGEST",value:$x},{key:"PERSONAS_IMAGE_DIGEST",value:$p}]}')"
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
# The OAuth client metadata comes from the API through web.
metadata_url=https://staging.unset.sh/oauth-client-metadata.json
live="" healthy="" client=""
for _ in $(seq 1 18); do # up to 3 minutes
  healthy="$(curl -fsS -m 10 https://staging.unset.sh/health | jq -r '.status // empty')" || healthy=""
  live="$(curl -fsS -m 10 https://staging.unset.sh/_app/version.json | jq -r '.version // empty')" || live=""
  client="$(curl -fsS -m 10 "$metadata_url" | jq -r '.client_id // empty')" || client=""
  [ "$healthy" = ok ] && [ "$live" = "$expected" ] && [ "$client" = "$metadata_url" ] && break
  sleep 10
done
[ "$healthy" = ok ] || { echo "::error::Deployment $id finished but staging /health answers '${healthy:-nothing}', not ok."; exit 1; }
[ "$live" = "$expected" ] || {
  echo "::error::Deployment $id finished but staging serves web build '${live:-none}', not $expected (image $WEB)."
  exit 1
}
[ "$client" = "$metadata_url" ] || {
  echo "::error::Deployment $id finished but $metadata_url names client_id '${client:-none}'."
  exit 1
}
echo "Deployment finished; staging serves $SHA (web build $expected), and its OAuth client metadata." >> "$GITHUB_STEP_SUMMARY"
