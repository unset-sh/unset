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

passed_runs() { # <workflow file> -> the ids of its successful runs, once there is one
  local runs attempt
  for ((attempt = 0; attempt < tries; attempt++)); do
    # One request a round, so a run that finishes meanwhile is seen in the next. No answer is no news.
    runs="$(runs_at "$1" "$sha")" || runs=""
    if grep -q ' success$' <<<"$runs"; then
      sed -n 's/ success$//p' <<<"$runs"
      return
    fi
    if [ -n "$runs" ] && ! grep -q ' going$' <<<"$runs"; then
      die "$1 ended as $(sed -n '1s/.* //p' <<<"$runs") for $sha."
    fi
    sleep "$pause"
  done
  die "$1 has no finished run for $sha."
}

docker login ghcr.io --username "$ACTOR" --password-stdin <<<"$GH_TOKEN" >/dev/null
trap 'docker logout ghcr.io >/dev/null' EXIT
for pair in "$@"; do
  name="${pair%%=*}"
  runs="$(passed_runs "image-staging-$name.yml")"
  digest="$(digest_of $runs)"
  verified="$(bash "$here/staging-verify-image.sh" "$name" "$digest" "$sha")"
  image="${verified% *}"
  docker pull --quiet "$image" >/dev/null
  docker tag "$image" "${pair#*=}"
  echo "- \`${pair#*=}\` is \`$image\`" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
done
