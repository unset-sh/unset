#!/usr/bin/env bash
# Picks the staging commit and the API/web image digests pushed for it.
# Inputs (env): REPO, GH_TOKEN, IN_REF, IN_API, IN_WEB. Writes sha/api/web to $GITHUB_OUTPUT.
set -euo pipefail
hex='^sha256:[0-9a-f]{64}$'

# Successful staging image runs: "<sha> <run id>", newest first.
runs() {
  gh api "repos/$REPO/actions/workflows/$1/runs?branch=staging&event=push&status=success&per_page=50" \
    --jq '.workflow_runs[] | "\(.head_sha) \(.id)"'
}
# The pushed digest, read from the run's publish job log (the IMAGE env of its last step).
digest_of() { # <run id> <image name>
  local job
  job="$(gh api "repos/$REPO/actions/runs/$1/jobs" --jq '.jobs[] | select(.name | test("Push and attest")) | .id' | head -n1)"
  [ -n "$job" ] || return 1
  gh api "repos/$REPO/actions/jobs/$job/logs" \
    | grep -oE "ghcr\.io/unset-sh/staging/$2@sha256:[0-9a-f]{64}" | sort -u | sed 's/.*@//' | head -n1
}

if [ -n "$IN_API$IN_WEB" ]; then
  [[ "$IN_API" =~ $hex && "$IN_WEB" =~ $hex ]] || { echo "::error::Both digests must be sha256:<64 hex>."; exit 1; }
  [ -n "$IN_REF" ] || { echo "::error::Give ref with the digest overrides, so UNSET_COMMIT matches the images."; exit 1; }
  sha="$(gh api "repos/$REPO/commits/$IN_REF" --jq .sha)"
  api="$IN_API"; web="$IN_WEB"
else
  mapfile -t api_runs < <(runs image-staging-api.yml)
  mapfile -t web_runs < <(runs image-staging-web.yml)
  want=""
  [ -z "$IN_REF" ] || want="$(gh api "repos/$REPO/commits/$IN_REF" --jq .sha)"