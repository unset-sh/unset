#!/usr/bin/env bash
# Fetches the images staging's image workflows pushed for a commit, so a test stack runs the build that is deployed and
# not one of its own. Waits for each build, checks it (staging-verify-image.sh), pulls it by digest and tags it with the
# local name the stack uses.
# Usage: staging-published-images.sh <40-hex commit> <image name>=<local tag>...
# Needs REPO, ACTOR and GH_TOKEN (actions, packages and attestations: read).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
source "$here/staging-image-runs.sh"
tries="${IMAGE_WAIT_TRIES:-80}" # 20 minutes
pause="${IMAGE_WAIT_PAUSE_S:-15}"
die() {
  echo "::error::$1" >&2
  exit 1
}
sha="${1:-}"
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || die "Give the full 40-character commit SHA, not '$sha'."
shift

built_run() { # <workflow file> -> the id of its successful run, once there is one
  local run ended attempt
  for ((attempt = 0; attempt < tries; attempt++)); do
    run="$(run_at "$1" "$sha")"
    if [ -n "$run" ]; then
      echo "$run"
      return
    fi
    ended="$(gh api "repos/$REPO/actions/workflows/$1/runs?branch=staging&event=push&head_sha=$sha&per_page=1" \
      --jq '.workflow_runs[0] | select(.status == "completed") | .conclusion')"
    [ -z "$ended" ] || die "$1 ended as $ended for $sha."
    sleep "$pause"
  done
  die "$1 has no finished run for $sha."
}

docker login ghcr.io --username "$ACTOR" --password-stdin <<<"$GH_TOKEN" >/dev/null
trap 'docker logout ghcr.io >/dev/null' EXIT
for pair in "$@"; do
  name="${pair%%=*}"
  run="$(built_run "image-staging-$name.yml")"
  digest="$(digest_of "$run")"
  verified="$(bash "$here/staging-verify-image.sh" "$name" "$digest" "$sha")"
  image="${verified% *}"
  docker pull --quiet "$image" >/dev/null
  docker tag "$image" "${pair#*=}"
  echo "- \`${pair#*=}\` is \`$image\`" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
done
