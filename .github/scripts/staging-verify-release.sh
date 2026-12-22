#!/usr/bin/env bash
# Checks every image of ours that a deploy of one commit starts, before any of them is deployed: the digests picked for
# it, which must be built from that commit, and the digests its Compose file pins, which must be built from the commit
# pinned-images.json records for them. One that fails, or that cannot be checked, exits 1.
# Usage: staging-verify-release.sh <40-hex commit> <name>=<sha256:digest>...
# Needs what staging-verify-image.sh needs, and contents: read.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
staging=deploy/environments/staging
registry=ghcr.io/unset-sh/staging
die() {
  echo "::error::$1" >&2
  exit 1
}
sha="${1:-}"
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || die "Give the full 40-character commit SHA, not '$sha'."
shift
[ "$#" -gt 0 ] || die "Give the images picked for $sha."

picked=" "
for image in "$@"; do
  bash "$here/staging-verify-image.sh" "${image%%=*}" "${image#*=}" "$sha"
  picked+="${image%%=*} "
done

# The Compose file as Coolify will read it, at the deployed commit and not at this workflow's.
raw() { gh api "repos/$REPO/contents/$1?ref=${2:-$sha}" -H "Accept: application/vnd.github.raw+json"; }
compose="$(raw "$staging/compose.coolify.yaml")" || die "Cannot read staging's Compose file at $sha."
# A file at a commit, or nothing when its folder does not list it.
raw_if_there() { # <folder> <file> <commit>
  local files
  files="$(gh api "repos/$REPO/contents/$1?ref=$3" --jq '.[].name')" || return 1
  if grep -qxF "$2" <<<"$files"; then raw "$1/$2" "$3"; fi
}
# Nothing for a commit from before the record: its pins are checked for everything but their commit.
recorded="$(raw_if_there "$staging" pinned-images.json "$sha")" || die "Cannot read pinned-images.json at $sha."

# The runner's protocol at a commit; 1 from before the file. A runner works with an API whose number is not above its own.
protocol_at() {
  local number
  number="$(raw_if_there apps/plugin-runner protocol-version "$1")" || return 1
  number="${number:-1}"
  [[ "$number" =~ ^[1-9][0-9]*$ ]] || return 1
  echo "$number"
}

images="$(grep -oE "$registry/[^[:space:]\"']+" <<<"$compose" | sort -u)" || die "Staging's Compose file at $sha names no image of ours."
while read -r image; do
  name="${image#"$registry"/}"
  name="${name%%[@:]*}"
  if [[ "$image" =~ ^$registry/[a-z0-9-]+@sha256:\$\{[A-Z_]+ ]]; then
    [[ "$picked" == *" $name "* ]] || die "$name at $sha takes its digest from a variable, but no digest was picked for it."
    continue
  fi
  source=unrecorded
  if [ -n "$recorded" ]; then
    source="$(jq -r --arg image "$image" '.[$image] // empty' <<<"$recorded")"
    [ -n "$source" ] || die "$image has no source commit in $staging/pinned-images.json at $sha."
  fi
  verified="$(bash "$here/staging-verify-image.sh" "$name" "${image#*@}" "$source")"
  echo "$verified"
  if [ "$name" = plugin-runner ]; then
    built="${verified##* }"
    needed="$(protocol_at "$sha")" || die "Cannot read the plugin runner's protocol at $sha."
    spoken="$(protocol_at "$built")" || die "Cannot read the plugin runner's protocol at $built."
    [ "$spoken" -ge "$needed" ] || die "$sha needs a plugin runner that speaks protocol $needed, and the pinned one, built from $built, speaks $spoken. Pin a newer one first (staging's README)."
  fi
  echo "- pinned: \`${verified% *}\`, built from \`${verified##* }\`" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
done <<<"$images"
