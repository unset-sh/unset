# shellcheck shell=bash
# A release: one commit and the digests of the six images built from it, in local/releases/<commit>. images.sh writes
# the file once all six are built, and deploy.sh takes nothing else. Sourced by both.
release_images="api web image-worker plugin-runner plugin-hello plc"
release_file() { echo "local/releases/$1"; }
release_digest() { sed -n "s/^$2=//p" "$(release_file "$1")"; }

# release_complete <file> <commit>: the commit, and one well-formed digest for each image, no two alike.
release_complete() {
  local name
  [[ -f $1 ]] || return 1
  [[ $(grep -cx "UNSET_COMMIT=$2" "$1") == 1 ]] || return 1
  for name in $release_images; do
    [[ $(grep -cE "^$name=sha256:[0-9a-f]{64}$" "$1") == 1 ]] || return 1
  done
  [[ $(wc -l < "$1" | tr -d ' ') == 7 && $(sed -n 's/^.*=sha256://p' "$1" | sort -u | wc -l | tr -d ' ') == 6 ]]
}

# release_rendered <commit> <manifest>...: every image is named by digest, and each of ours by this release's.
release_rendered() {
  local commit=$1 image name found=""
  shift
  for image in $(sed -nE 's/^[- ]*(image|imageName): *"?([^" ]+)"?$/\2/p' "$@" | sort -u); do
    [[ $image =~ @sha256:[0-9a-f]{64}$ ]] || { echo "Not named by digest: $image" >&2; return 1; }
    [[ $image == *unset/* ]] || continue
    name=${image#localhost:30500/unset/}
    name=${name%@*}
    [[ $image == "localhost:30500/unset/$name@$(release_digest "$commit" "$name")" ]] ||
      { echo "Not this release's image: $image" >&2; return 1; }
    found="$found $name"
  done
  for name in $release_images; do
    [[ " $found " == *" $name "* ]] || { echo "The manifests do not name the image $name" >&2; return 1; }
  done
}
