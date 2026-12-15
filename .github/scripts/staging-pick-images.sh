#!/usr/bin/env bash
# Picks the staging commit and the digests of the images staging runs, pushed for it.
# Inputs (env): REPO, GH_TOKEN, IN_REF, IN_API, IN_WEB, IN_CHAT_DOOR, IN_SYNAPSE, IN_IMAGE_WORKER, IN_INDEXER, IN_PERSONAS.
# Writes sha/api/web/chat_door/synapse/image_worker/indexer/personas to $GITHUB_OUTPUT.
set -euo pipefail

hex='^sha256:[0-9a-f]{64}$'

die() {
  echo "::error::$1"
  exit 1
}

# Whether a commit builds the indexer image; before it did and since it stopped, the API image runs the indexer and no
# indexer digest exists.
has_indexer_image() {
  gh api "repos/$REPO/contents/apps/indexer/Dockerfile?ref=$1" --silent 2>/dev/null
}

full_sha() {
  gh api "repos/$REPO/commits/$1" --jq .sha
}

# The id of a successful push run of a workflow on staging at a commit, or nothing. The conclusion is read from each
# run: the API's status=success filter can leave out a run that has finished successfully.
run_at() {
  gh api "repos/$REPO/actions/workflows/$1/runs?branch=staging&event=push&head_sha=$2&per_page=20" \
    --jq '[.workflow_runs[] | select(.conclusion == "success")][0].id // empty'
}

# The pushed digest, which each image workflow's "pushed" job carries in its name.
digest_of() {
  gh api "repos/$REPO/actions/runs/$1/jobs" --jq '.jobs[].name' | sed -nE 's/^pushed (sha256:[0-9a-f]{64})$/\1/p' | head -n1
}

if [ -n "$IN_REF" ]; then
  candidates="$(full_sha "$IN_REF")"
else
  candidates="$(gh api "repos/$REPO/actions/workflows/ci.yml/runs?branch=staging&event=push&per_page=50" \
    --jq '.workflow_runs[] | select(.conclusion == "success") | .head_sha')"
fi

overrides="$IN_API$IN_WEB$IN_CHAT_DOOR$IN_SYNAPSE$IN_IMAGE_WORKER$IN_INDEXER$IN_PERSONAS"
if [ -n "$overrides" ] && [ -z "$IN_REF" ]; then
  die "Give ref with the digest overrides, so UNSET_COMMIT matches the images."
fi

sha=""
for candidate in $candidates; do
  if [ -z "$(run_at ci.yml "$candidate")" ]; then
    continue
  fi
  indexer_image=true
  has_indexer_image "$candidate" || indexer_image=false
  if [ -n "$overrides" ]; then
    sha="$candidate"
    api="$IN_API" web="$IN_WEB" chat_door="$IN_CHAT_DOOR" synapse="$IN_SYNAPSE" image_worker="$IN_IMAGE_WORKER" indexer="$IN_INDEXER" personas="$IN_PERSONAS"
    break
  fi
  api_run="$(run_at image-staging-api.yml "$candidate")"
  web_run="$(run_at image-staging-web.yml "$candidate")"
  door_run="$(run_at image-staging-chat-door.yml "$candidate")"
  synapse_run="$(run_at image-staging-chat-server-policy.yml "$candidate")"
  worker_run="$(run_at image-staging-image-worker.yml "$candidate")"
  indexer_run=""
  if [ "$indexer_image" = true ]; then indexer_run="$(run_at image-staging-indexer.yml "$candidate")"; fi
  personas_run="$(run_at image-staging-personas.yml "$candidate")"
  if [ -n "$api_run" ] && [ -n "$web_run" ] && [ -n "$door_run" ] && [ -n "$synapse_run" ] && [ -n "$worker_run" ] && { [ "$indexer_image" = false ] || [ -n "$indexer_run" ]; } && [ -n "$personas_run" ]; then
    sha="$candidate"
    api="$(digest_of "$api_run")"
    web="$(digest_of "$web_run")"
    chat_door="$(digest_of "$door_run")"
    synapse="$(digest_of "$synapse_run")"
    image_worker="$(digest_of "$worker_run")"
    indexer=""
    if [ "$indexer_image" = true ]; then indexer="$(digest_of "$indexer_run")"; fi
    personas="$(digest_of "$personas_run")"
    break
  fi
done
if [ -z "$sha" ]; then
  die "No commit ${IN_REF:-on staging} has a successful push ci run and, unless overridden, successful API, web, chat-door, chat-server-policy, image-worker, indexer and personas staging image builds."
fi

pairs=("API:$api" "web:$web" "chat-door:$chat_door" "chat-server-policy:$synapse" "image-worker:$image_worker" "personas:$personas")
if [ "$indexer_image" = true ]; then
  pairs+=("indexer:$indexer")
elif [ -n "$indexer" ]; then
  die "$sha builds no indexer image (the API image runs the indexer there), so leave the indexer digest out."
fi
for pair in "${pairs[@]}"; do
  if ! [[ "${pair#*:}" =~ $hex ]]; then
    die "The ${pair%%:*} digest '${pair#*:}' is not sha256:<64 hex>."
  fi
done

{
  echo "sha=$sha"
  echo "api=${api#sha256:}"
  echo "web=${web#sha256:}"
  echo "chat_door=${chat_door#sha256:}"
  echo "synapse=${synapse#sha256:}"
  echo "image_worker=${image_worker#sha256:}"
  echo "indexer=${indexer#sha256:}"
  echo "personas=${personas#sha256:}"
} >> "$GITHUB_OUTPUT"
{
  echo "## Deploying \`$sha\` to staging"
  echo "- API: \`ghcr.io/unset-sh/staging/api@$api\`"
  echo "- web: \`ghcr.io/unset-sh/staging/web@$web\`"
  echo "- chat-door: \`ghcr.io/unset-sh/staging/chat-door@$chat_door\`"
  echo "- chat-server-policy: \`ghcr.io/unset-sh/staging/chat-server-policy@$synapse\`"
  echo "- image-worker: \`ghcr.io/unset-sh/staging/image-worker@$image_worker\`"
  if [ -n "$indexer" ]; then echo "- indexer: \`ghcr.io/unset-sh/staging/indexer@$indexer\`"; fi
  echo "- personas: \`ghcr.io/unset-sh/staging/personas@$personas\`"
} >> "$GITHUB_STEP_SUMMARY"
