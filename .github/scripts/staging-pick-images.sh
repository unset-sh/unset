#!/usr/bin/env bash
# Picks the staging commit and the API/web image digests pushed for it.
# Inputs (env): REPO, GH_TOKEN, IN_REF, IN_API, IN_WEB. Writes sha/api/web to $GITHUB_OUTPUT.
set -euo pipefail

hex='^sha256:[0-9a-f]{64}$'

die() {
  echo "::error::$1"
  exit 1
}

full_sha() {
  gh api "repos/$REPO/commits/$1" --jq .sha
}

# Successful staging image runs as "<sha>:<run id>", newest first.
runs() {
  gh api "repos/$REPO/actions/workflows/$1/runs?branch=staging&event=push&status=success&per_page=50" \
    --jq '.workflow_runs[] | "\(.head_sha):\(.id)"'
}

# The pushed digest, read from the publish job log of a run.
digest_of() {
  local job
  job="$(gh api "repos/$REPO/actions/runs/$1/jobs" --jq '.jobs[] | select(.name | test("Push and attest")) | .id' | head -n1)"
  if [ -z "$job" ]; then
    return 0
  fi
  # Logs carry ANSI colour codes, which gh refuses to print without this flag. Only the attested digest is the
  # pushed image; the log also names other digests, which an alphabetical pick could return.
  gh api --allow-escape-sequences "repos/$REPO/actions/jobs/$job/logs" \
    | grep -oE "Attestation created for ghcr\.io/unset-sh/staging/$2@sha256:[0-9a-f]{64}" | sed 's/.*@//' | head -n1
}

if [ -n "$IN_API$IN_WEB" ]; then
  if [ -z "$IN_REF" ]; then
    die "Give ref with the digest overrides, so UNSET_COMMIT matches the images."
  fi
  sha="$(full_sha "$IN_REF")"
  api="$IN_API"
  web="$IN_WEB"
else
  want=""
  if [ -n "$IN_REF" ]; then
    want="$(full_sha "$IN_REF")"
  fi
  api_runs="$(runs image-staging-api.yml)"
  web_runs="$(runs image-staging-web.yml)"
  sha=""
  api_run=""
  web_run=""
  for a in $api_runs; do
    candidate="${a%%:*}"
    if [ -n "$want" ] && [ "$candidate" != "$want" ]; then
      continue
    fi
    for w in $web_runs; do
      if [ "${w%%:*}" = "$candidate" ]; then
        sha="$candidate"
        api_run="${a##*:}"
        web_run="${w##*:}"
        break 2
      fi
    done
  done
  if [ -z "$sha" ]; then
    die "No commit ${want:-on staging} has successful API and web staging image builds."
  fi
  api="$(digest_of "$api_run" api)"
  web="$(digest_of "$web_run" web)"
fi

if ! [[ "$api" =~ $hex ]]; then
  die "The API digest '$api' is not sha256:<64 hex>."
fi
if ! [[ "$web" =~ $hex ]]; then
  die "The web digest '$web' is not sha256:<64 hex>."
fi

{
  echo "sha=$sha"
  echo "api=${api#sha256:}"
  echo "web=${web#sha256:}"
} >> "$GITHUB_OUTPUT"
{
  echo "## Deploying \`$sha\` to staging"
  echo "- API: \`ghcr.io/unset-sh/staging/api@$api\`"
  echo "- web: \`ghcr.io/unset-sh/staging/web@$web\`"
} >> "$GITHUB_STEP_SUMMARY"
