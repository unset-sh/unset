#!/usr/bin/env bash
# Picks the staging commit and the digests of the images staging runs, pushed for it.
# Inputs (env): REPO, GH_TOKEN, IN_REF, IN_API, IN_WEB, IN_CHAT_DOOR, IN_SYNAPSE, IN_IMAGE_WORKER, IN_INDEXER, IN_PERSONAS.
# Writes sha/api/web/chat_door/synapse/image_worker/indexer/personas to $GITHUB_OUTPUT.
set -euo pipefail
source "$(dirname "$0")/staging-image-runs.sh"

hex='^sha256:[0-9a-f]{64}$'

die() {
  echo "::error::$1"
  exit 1
}

# Whether a commit builds the indexer image; before it did and since it stopped, the API image runs the indexer and no
# indexer digest exists. Only a missing file at a commit that can be read says it does not.
has_indexer_image() {
  local said
  if said="$(gh api "repos/$REPO/contents/apps/indexer/Dockerfile?ref=$1" --silent 2>&1)"; then return 0; fi
  if [[ "$said" == *"(HTTP 404)"* ]] && gh api "repos/$REPO/commits/$1" --silent; then return 1; fi
  die "Cannot tell whether $1 builds an indexer image: $said"
}

full_sha() {
  gh api "repos/$REPO/commits/$1" --jq .sha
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
  passed="$(passed_at ci.yml "$candidate")"
  if [ -z "$passed" ]; then continue; fi
  images=(api web chat-door chat-server-policy image-worker personas)
  if has_indexer_image "$candidate"; then images+=(indexer); fi
  if [ -z "$overrides" ]; then
    for image in "${images[@]}"; do
      passed="$(passed_at "image-staging-$image.yml" "$candidate")"
      if [ -z "$passed" ]; then continue 2; fi
    done
  fi
  sha="$candidate"
  break
done
if [ -z "$sha" ]; then
  die "No commit ${IN_REF:-on staging} has a successful push ci run and, unless overridden, successful API, web, chat-door, chat-server-policy, image-worker, indexer and personas staging image builds."
fi
if [ -n "$IN_INDEXER" ] && [[ " ${images[*]} " != *" indexer "* ]]; then
  die "$sha builds no indexer image (the API image runs the indexer there), so leave the indexer digest out."
fi

# The digest of one image: what the commit's runs pushed or, with overrides, the one typed in, when one of them pushed it.
digest_for() { # <image> <typed-in digest>
  local passed pushed
  passed="$(passed_at "image-staging-$1.yml" "$sha")" || return 1
  if [ -z "$overrides" ]; then
    digest_of $passed
    return
  fi
  if ! [[ "$2" =~ $hex ]]; then die "The $1 digest '$2' is not sha256:<64 hex>." >&2; fi
  pushed="$(pushed_by $passed)" || return 1
  if ! grep -qxF "$2" <<<"$pushed"; then die "The $1 digest $2 was pushed by no successful run of $sha." >&2; fi
  echo "$2"
}
api="$(digest_for api "$IN_API")"
web="$(digest_for web "$IN_WEB")"
chat_door="$(digest_for chat-door "$IN_CHAT_DOOR")"
synapse="$(digest_for chat-server-policy "$IN_SYNAPSE")"
image_worker="$(digest_for image-worker "$IN_IMAGE_WORKER")"
personas="$(digest_for personas "$IN_PERSONAS")"
indexer=""
if [[ " ${images[*]} " == *" indexer "* ]]; then indexer="$(digest_for indexer "$IN_INDEXER")"; fi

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
