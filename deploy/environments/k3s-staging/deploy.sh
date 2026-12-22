#!/usr/bin/env bash
# Deploys the images named in local/images.env (images.sh) to the cluster, in dependency order: data services, OpenFGA's
# schema, store and model, the identity services and the edge, the lexicons, the database migration, and only then the
# API and what calls it. Safe to run again: the store and the lexicon account are made once, and nothing restarts
# whose manifest did not change. Ids made on the way are kept in the cluster's `ids` ConfigMap.
set -euo pipefail
cd "$(dirname "$0")"
export KUBECONFIG="${KUBECONFIG:?Set KUBECONFIG to the file for this cluster}"
k() { kubectl -n unset "$@"; }
value() { sed -n "s/^$1=//p" local/images.env; }
id() { k get configmap ids -o json 2>/dev/null | jq -r --arg key "$1" '.data[$key] // empty'; }
keep() {
  [[ -n $2 ]] || { echo "No $1 in the job's output" >&2; exit 1; }
  k create configmap ids --dry-run=client -o yaml | k create -f - >/dev/null 2>&1 || true
  k patch configmap ids --type=merge -p "$(jq -n --arg key "$1" --arg value "$2" '{data: {($key): $value}}')" >/dev/null
}

commit=$(value UNSET_COMMIT)
[[ $commit =~ ^[0-9a-f]{40}$ ]] || { echo "Run ./images.sh first" >&2; exit 1; }

# The rendered environment: ./app with this deployment's image digests and ids, and ./edge.
render() {
  mkdir -p local/app
  {
    echo "apiVersion: kustomize.config.k8s.io/v1beta1"
    echo "kind: Kustomization"
    echo "namespace: unset"
    echo "resources: [../../app]"
    echo "configMapGenerator:"
    echo "  - name: release"
    echo "    behavior: merge"
    echo "    literals:"
    echo "      - UNSET_COMMIT=$commit"
    echo "      - OPENFGA_STORE_ID=$(id OPENFGA_STORE_ID)"
    echo "      - OPENFGA_MODEL_ID=$(id OPENFGA_MODEL_ID)"
    echo "      - PLUGIN_PACKAGES=$(id PLUGIN_PACKAGES)"
    echo "      - PLUGIN_WORKER_PUBLIC_KEY=$(k get configmap public-keys -o jsonpath='{.data.plugin_worker_public_key}')"
    # A cluster whose first database no longer fits the migrations names its next one here (README, Start a new database).
    if [[ -n $(id PG_DATABASE) ]]; then
      echo "  - { name: postgres-client, behavior: merge, literals: [PG_DATABASE=$(id PG_DATABASE)] }"
    fi
    echo "images:"
    for name in api web image-worker plugin-runner plugin-hello plc; do
      echo "  - { name: unset/$name, newName: localhost:30500/unset/$name, digest: \"$(value "$name")\" }"
    done
  } > local/app/kustomization.yaml
  kubectl kustomize --load-restrictor LoadRestrictionsNone local/app > local/app.yaml
  kubectl kustomize --load-restrictor LoadRestrictionsNone edge > local/edge.yaml
}
phase() {
  local file
  for file in cluster-dns.yaml local/app.yaml local/edge.yaml; do
    if grep -qE "unset\.sh/phase: $1( |\}|$)" "$file"; then
      kubectl apply --server-side --field-manager=deploy.sh -l "unset.sh/phase=$1" -f "$file"
    fi
  done
}
# A finished Job cannot be changed, so each run starts from none. Prints what the Job printed, if it succeeded.
job() {
  k delete job "$1" --ignore-not-found --wait >/dev/null
  phase "$1" >&2
  until [[ -n $(k get job "$1" -o jsonpath='{.status.succeeded}{.status.conditions[?(@.type=="Failed")].type}') ]]; do sleep 2; done
  if [[ $(k get job "$1" -o jsonpath='{.status.succeeded}') != 1 ]]; then
    k describe job "$1" >&2
    k logs -l "batch.kubernetes.io/job-name=$1" --tail=20 --ignore-errors >&2 || true
    echo "Job $1 failed" >&2
    exit 1
  fi
  k logs "job/$1" --tail=20
}
rolled_out() {
  local each
  for each in "$@"; do k rollout status "$each" --timeout=600s; done
}

kubectl apply --server-side --field-manager=deploy.sh -f app/namespace.yaml
kubectl create namespace unset-edge --dry-run=client -o yaml | kubectl apply --server-side --field-manager=deploy.sh -f -
./secrets.sh
render
phase config
phase data
k wait --for=condition=Ready cluster.postgresql.cnpg.io/postgres cluster.postgresql.cnpg.io/plc-db --timeout=900s
rolled_out deployment/valkey statefulset/valkey-queue statefulset/rustfs deployment/mailpit

job openfga-migrate
phase openfga
rolled_out deployment/openfga
if [[ -z $(id OPENFGA_STORE_ID) ]]; then keep OPENFGA_STORE_ID "$(job openfga-store | tail -1)"; fi
# A model is immutable, so one is written only for a commit that has none.
if [[ $(id OPENFGA_MODEL_COMMIT) != "$commit" ]]; then
  keep OPENFGA_MODEL_ID "$(job openfga-model | tail -1)"
  keep OPENFGA_MODEL_COMMIT "$commit"
fi

phase identity
rolled_out deployment/plc statefulset/pds deployment/handle-dns
kubectl -n unset-edge rollout status daemonset/traefik --timeout=600s
# The PDS serves the lexicons itself, and sign-in reads its permissions there, so a commit that changes them publishes.
root=$(git rev-parse --show-toplevel)
lexicons=$(git -C "$root" rev-parse "$commit:packages/lexicons/lexicons/sh/unset")
if [[ $(id LEXICONS) != "$lexicons" ]]; then
  files=$(mktemp -d)
  # File names carry the path, because a ConfigMap has no folders.
  git -C "$root" archive "$commit" packages/lexicons/lexicons/sh/unset | tar -x -C "$files"
  mkdir "$files/flat"
  (cd "$files/packages/lexicons/lexicons/sh/unset" && find . -name '*.json' | while read -r file; do
    cp "$file" "$files/flat/$(printf %s "${file#./}" | tr / .)"
  done)
  k create configmap lexicons --from-file="$files/flat" --dry-run=client -o yaml | kubectl apply --server-side --field-manager=deploy.sh -f -
  did=$(job pds-setup | sed -n 's/^PDS_LEXICON_AUTHORITY_DID=//p')
  [[ -n $did ]] || { echo "No lexicon account" >&2; exit 1; }
  k create configmap pds-lexicon --from-literal="PDS_LEXICON_AUTHORITY_DID=$did" --dry-run=client -o yaml | k apply -f -
  k rollout restart statefulset/pds
  rolled_out statefulset/pds
  keep LEXICONS "$lexicons"
fi

job plugin-store-account
keep PLUGIN_PACKAGES "$(job plugin-hello | grep -oE '[0-9a-f]{64}' | tail -1)"
job migrate
render
phase config
phase app
rolled_out deployment/api deployment/web deployment/graph-worker deployment/image-worker deployment/plugin-worker \
  deployment/plugin-runner statefulset/tap deployment/indexer
echo "Deployed $commit"
