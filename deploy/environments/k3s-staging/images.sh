#!/usr/bin/env bash
# Builds this environment's images inside the cluster from one commit and writes their digests to local/images.env.
#   ./images.sh [commit]   (default HEAD; uncommitted changes are never built)
# The commit goes in each image's org.opencontainers.image.revision label. Images go to the cluster's own registry only.
set -euo pipefail
cd "$(dirname "$0")"
export KUBECONFIG="${KUBECONFIG:?Set KUBECONFIG to the file for this cluster}"
root=$(git rev-parse --show-toplevel)
commit=$(git rev-parse --verify "${1:-HEAD}^{commit}")
k() { kubectl -n unset-build "$@"; }

kubectl apply -k builder >/dev/null
k rollout status deployment/registry --timeout=300s >/dev/null
kubectl apply -f builder/builder.yaml >/dev/null
trap 'k delete pod builder --wait=false >/dev/null' EXIT
k wait --for=condition=Ready pod/builder --timeout=300s >/dev/null
git -C "$root" archive "$commit" | k exec -i builder -- sh -c 'rm -rf /var/lib/buildkit/src && mkdir /var/lib/buildkit/src && tar -x -C /var/lib/buildkit/src'

mkdir -p local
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
mv "$new" local/images.env
cat local/images.env
