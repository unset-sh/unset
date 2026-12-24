#!/usr/bin/env bash
# Builds this environment's images inside the cluster from one commit and writes their digests to local/releases/<commit>.
#   ./images.sh [commit] [--again]   (default HEAD; uncommitted changes are never built)
# A commit that has its release is not built again, unless --again says the registry lost its images. One build runs at
# a time: the builder pod is made new for each, and making it fails while another exists.
# The commit goes in each image's org.opencontainers.image.revision label. Images go to the cluster's own registry only.
set -euo pipefail
. "$(dirname "$0")/cluster.sh"
cd "$(dirname "$0")"
# shellcheck source=release.sh
. ./release.sh
again=""
if [[ ${!#} == --again ]]; then
  again=yes
  set -- "${@:1:$#-1}"
fi
root=$(git rev-parse --show-toplevel)
commit=$(git rev-parse --verify "${1:-HEAD}^{commit}")
k() { kubectl -n unset-build "$@"; }
if [[ -z $again ]] && release_complete "$(release_file "$commit")" "$commit"; then
  echo "$commit has its release already: $(release_file "$commit")"
  exit 0
fi

kubectl apply -k builder >/dev/null
k rollout status deployment/registry --timeout=300s >/dev/null
# The registry has no password: whoever reaches it can read every image and fill its disk. A deployment names digests,
# so an image cannot be swapped there. It must still answer nobody but the nodes.
./exposure-test.sh registry >&2 || { echo "The registry must be closed to the network first (README, Before you start)" >&2; exit 1; }
if [[ -n $(k get pod builder --ignore-not-found -o jsonpath='{.metadata.deletionTimestamp}') ]]; then
  k wait --for=delete pod/builder --timeout=120s >/dev/null
fi
kubectl create -f builder/builder.yaml >/dev/null || {
  echo "Another build runs, or one was cut off. If none runs: ./cluster.sh kubectl -n unset-build delete pod builder" >&2
  exit 1
}
trap 'k delete pod builder --wait=false >/dev/null' EXIT
k wait --for=condition=Ready pod/builder --timeout=300s >/dev/null
# Read to its end, as in deploy.sh.
git -C "$root" archive "$commit" | k exec -i builder -- sh -c 'rm -rf /var/lib/buildkit/src && mkdir /var/lib/buildkit/src && tar -x -C /var/lib/buildkit/src && cat > /dev/null'

mkdir -p local/releases
new=$(mktemp)
echo "UNSET_COMMIT=$commit" > "$new"
# build <name> <Dockerfile, from the repository root> <context>
build() {
  local digest
  echo "Building $1 from $commit" >&2
  k exec builder -- sh -euc '
    cd /var/lib/buildkit/src
    buildctl build --progress=plain --frontend=dockerfile.v0 --opt platform=linux/amd64 \
      --local context="$3" --local dockerfile="$(dirname "$2")" --opt filename="$(basename "$2")" \
      --opt label:org.opencontainers.image.revision="$4" \
      --output type=image,name=registry:5000/unset/"$1":"$4",push=true,registry.insecure=true \
      --metadata-file /tmp/meta.json >/tmp/build.log 2>&1 || { tail -40 /tmp/build.log >&2; exit 1; }' \
    build "$1" "$2" "$3" "$commit"
  digest=$(k exec builder -- cat /tmp/meta.json | jq -er '."containerimage.digest"')
  echo "$1=$digest" >> "$new"
}
build api apps/api/Dockerfile .
build web apps/web/Dockerfile .
build image-worker apps/image-worker/Dockerfile .
build plugin-runner apps/plugin-runner/Dockerfile .
build plugin-hello packages/plugins/hello/Dockerfile .
build plc deploy/environments/staging/plc/Dockerfile .
release_complete "$new" "$commit" || { echo "The build gave no complete set of digests" >&2; exit 1; }
mv "$new" "$(release_file "$commit")"
cat "$(release_file "$commit")"
