#!/usr/bin/env bash
# Deploys one commit to the cluster: the images of its release (images.sh), and the manifests, settings and set-up
# scripts of that same commit, never those of the working tree.
#   ./deploy.sh [commit]   (default HEAD)
# In dependency order: data services, the identity services and the edge, the
# lexicons, the database migration, and only then the API and what calls it. Safe to run again: the store and the
# lexicon account are made once, and nothing restarts whose manifest did not change. Ids made on the way are kept in the
# cluster's `ids` ConfigMap, and one deployment runs at a time, by its `deploy-lock`.
set -euo pipefail
. "$(dirname "$0")/cluster.sh"
cd "$(dirname "$0")"
# shellcheck source=release.sh
. ./release.sh
# The one release with OpenFGA that this cluster may go back to: the full hash of the last commit before OpenFGA left
# (README, Take OpenFGA away). Set here and nowhere else.
openfga_release=80b6cd7474a7736689294ec94c43225246389993
k() { kubectl -n unset "$@"; }
# Reads what earlier runs kept. Empty only when the cluster says it has none: a failed read stops the run, because
# without the names kept there this would deploy on the first database.
ids=""
read_kept() {
  ids=$(k get configmap ids --ignore-not-found -o json) || { echo "Could not read ids; stopped" >&2; exit 1; }
}
id() { jq -r --arg key "$1" '.data[$key] // empty' <<< "$ids"; }
keep() {
  [[ -n $2 ]] || { echo "No $1 in the job's output" >&2; exit 1; }
  k create configmap ids --dry-run=client -o yaml | k create -f - >/dev/null 2>&1 || true
  k patch configmap ids --type=merge -p "$(jq -n --arg key "$1" --arg value "$2" '{data: {($key): $value}}')" >/dev/null
  read_kept
}

root=$(git rev-parse --show-toplevel)
commit=$(git rev-parse --verify "${1:-HEAD}^{commit}")
release_complete "$(release_file "$commit")" "$commit" ||
  { echo "Nothing was changed: $commit has no complete release. Run ./images.sh $commit first" >&2; exit 1; }
tree=$(mktemp -d)
locked=""
trap 'if [[ -n $locked ]]; then k delete configmap deploy-lock >/dev/null; fi; rm -rf "$tree"' EXIT
git -C "$root" archive "$commit" deploy packages/lexicons/lexicons | tar -x -C "$tree"
source=$tree/deploy/environments/k3s-staging
[[ -d $source ]] || { echo "Nothing was changed: $commit has no K3s environment" >&2; exit 1; }

# The rendered environment: the commit's app/ with this deployment's image digests and ids, and its edge/.
# It stays in this run's own folder, so another run cannot change what this one applies.
render() {
  local outside
  read_kept
  # Whether mail goes to the outside too (secrets.sh, mail/).
  outside=$(k get secret mail-relay --ignore-not-found -o name) || { echo "Could not read whether mail goes out; stopped" >&2; exit 1; }
  mkdir -p "$source/local/app"
  {
    echo "apiVersion: kustomize.config.k8s.io/v1beta1"
    echo "kind: Kustomization"
    echo "namespace: unset"
    echo "resources: [../../app]"
    if [[ -d $source/mail && -n $outside ]]; then echo "components: [../../mail]"; fi
    echo "configMapGenerator:"
    echo "  - name: release"
    echo "    behavior: merge"
    echo "    literals:"
    echo "      - UNSET_COMMIT=$commit"
    # An API from before approvals runs every package it is given, also one switched off since, so it is given none.
    if grep -q "unset\.sh/plugin-source:" "$tree/deploy/services/unset/kubernetes.yaml"; then
      echo "      - PLUGIN_PACKAGES=$(id PLUGIN_PACKAGES)"
    else
      echo "      - PLUGIN_PACKAGES="
    fi
    # A cluster whose first database no longer fits the migrations names its next one here (README, Start a new database).
    if [[ -n $(id PG_DATABASE) ]]; then
      echo "  - { name: postgres-client, behavior: merge, literals: [PG_DATABASE=$(id PG_DATABASE)] }"
    fi
    echo "images:"
    for name in $release_images; do
      echo "  - { name: unset/$name, newName: localhost:30500/unset/$name, digest: \"$(release_digest "$commit" "$name")\" }"
    done
  } > "$source/local/app/kustomization.yaml"
  kubectl kustomize --load-restrictor LoadRestrictionsNone "$source/local/app" > "$tree/app.yaml"
  kubectl kustomize --load-restrictor LoadRestrictionsNone "$source/edge" > "$tree/edge.yaml"
  release_rendered "$commit" "$tree/app.yaml" "$tree/edge.yaml"
}
phase() {
  local file
  for file in "$source/cluster-dns.yaml" "$tree/app.yaml" "$tree/edge.yaml"; do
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
# Copies of the API that differ in one of these must not run together, and the manifest names how each stands. One from
# before it had a name, or no API at all, has none. A rolling update would run both at once, so when the names differ, in
# either direction, the old copies are gone first.
#   member-locks   how copies take turns at a member's data. Those that differ do not see each other, so the old ones are
#                  gone before `phase app` starts any.
#   schema         the last migration that an API without it cannot run on. The old ones cannot run on the next schema, so
#                  they are gone before the migration. The other way round is refused (refuse_older).
#   plugin-source  which plugins they offer, from where, and what an operator approved. The old ones read keys and
#                  settings the next release may take away, so they are gone before anything is changed.
marked() { sed -nE "s|.*unset\.sh/$1: *\"?([a-z0-9-]+).*|\1|p" "$tree/app.yaml"; }
stop_other() {
  local mark=$1 what=$2 live next
  live=$(k get deployment/api --ignore-not-found -o jsonpath="{.metadata.annotations.unset\.sh/$mark}") ||
    { echo "Could not read which $what the running API has; stopped" >&2; exit 1; }
  next=$(marked "$mark")
  [[ $live == "$next" ]] && return
  echo "Stopping the running API: its $what (${live:-unnamed}) differ from this commit's (${next:-unnamed})"
  # In the foreground: it ends once the last pod is gone.
  k delete deployment/api --ignore-not-found --cascade=foreground --wait
}
# Migrations only go forward, so a commit without the last one of those that the database has had cannot run on it. Each
# database's is kept under its own name: a next one starts empty.
schema_key() { local database; database=$(id PG_DATABASE); echo "SCHEMA.${database:-unset}"; }
refuse_older() {
  local had
  read_kept
  had=$(id "$(schema_key)")
  [[ -z $had || -n $(git -C "$root" ls-tree -d --name-only "$commit" "packages/db/migrations/" | sed -n "s|^packages/db/migrations/${had}_|&|p") ]] ||
    { echo "Nothing was changed: the database has migration $had, which $commit is from before and cannot run on (README, Roll back)" >&2; exit 1; }
}
rolled_out() {
  local each
  for each in "$@"; do k rollout status "$each" --timeout=600s; done
}

# One deployment runs at a time: this creates the lock, or stops when it is there.
take_lock() {
  # The lock lives in the namespace, so only a new cluster gets that first.
  local namespace
  namespace=$(kubectl get namespace unset --ignore-not-found -o name)
  [[ -n $namespace ]] || kubectl apply --server-side --field-manager=deploy.sh -f "$source/app/namespace.yaml"
  k create configmap deploy-lock --from-literal=deploying="$commit" --from-literal=since="$(date -u +%FT%TZ)" >/dev/null || {
    echo "Another deployment runs, or one was cut off: ./cluster.sh kubectl -n unset get configmap deploy-lock -o yaml. If none runs: ./cluster.sh kubectl -n unset delete configmap deploy-lock" >&2
    exit 1
  }
  locked=yes
}

# Once before anything is applied: a release that does not render, or names another image, changes nothing.
render
if grep -q "name: openfga$" "$tree/app.yaml"; then
  [[ $commit == "$openfga_release" ]] || { echo "Nothing was changed: $commit runs openfga, and the only such release to go back to is ${openfga_release:-not named yet (openfga_release)}" >&2; exit 1; }
  # OpenFGA has not heard of any change since it left, so it must not decide. Postgres has them all.
  [[ $(grep '^AUTHZ_MODE=' "$source/app/api.env") == AUTHZ_MODE=postgres ]] || { echo "Nothing was changed: $commit does not let Postgres decide permissions (AUTHZ_MODE)" >&2; exit 1; }
  # Its own scripts know how to set OpenFGA up. They read Git, so they run from a checkout, with this folder's local/.
  git -C "$root" -c core.hooksPath=/dev/null worktree add --quiet --detach "$tree/back" "$commit"
  trap 'if [[ -n $locked ]]; then k delete configmap deploy-lock >/dev/null; fi; git -C "$root" worktree remove --force "$tree/back"; rm -rf "$tree"' EXIT
  back=$tree/back/deploy/environments/k3s-staging
  ln -s "$PWD/local" "$back/local"
  # They stop no API whose locks differ, so that is done here, and nobody may start one until they are done. So this run
  # holds the lock from before to after, and its copy of their deploy.sh neither takes nor gives back one of its own.
  # Nor does it ask which plugins are approved, so it gets none to offer (render).
  # shellcheck disable=SC2016
  sed -e 's/^k create configmap deploy-lock .* || {$/[[ -n deploy-lock ]] || {/' -e 's/^locked=yes$/locked=/' \
    -e 's/PLUGIN_PACKAGES=$(id PLUGIN_PACKAGES)/PLUGIN_PACKAGES=/' "$back/deploy.sh" > "$tree/held.sh"
  [[ $(diff "$back/deploy.sh" "$tree/held.sh" | grep -c '^>') == 3 ]] || { echo "Nothing was changed: the deploy.sh of $commit takes its lock or lists its plugins in a way this one does not know" >&2; exit 1; }
  cat "$tree/held.sh" > "$back/deploy.sh"
  take_lock
  refuse_older
  stop_other plugin-source plugins
  stop_other member-locks locks
  "$back/deploy.sh" "$commit"
  exit
fi
if grep -q "name: plugin-worker$" "$tree/app.yaml"; then
  echo "Nothing was changed: $commit runs plugin-worker, which only its own scripts set up. Check it out and run its deploy.sh" >&2
  exit 1
fi
take_lock
# Under the lock, because another deployment could change what this looks at. A refusal gives the lock back.
# While a restore is under way nothing starts before it has switched, and the edge stays closed until restore.sh opens it.
restore=$(k get configmap restore --ignore-not-found -o jsonpath='{.data.step}') ||
  { echo "Could not read whether a restore is under way; stopped" >&2; exit 1; }
case $restore in
  "") ;;
  switched | back)
    grep -q "unset.sh/phase: open" "$tree/edge.yaml" || { echo "Nothing was changed: the edge of $commit cannot stay closed, and a restore is under way" >&2; exit 1; } ;;
  *) echo "Nothing was changed: a restore is under way and has not finished ($restore). See restore.sh" >&2; exit 1 ;;
esac
refuse_older
# While OpenFGA is still here, so may be API copies that write to it. They must decide from Postgres already: what the
# new copies change beside them reaches Postgres alone.
leaving=$(k get deployment/openfga --ignore-not-found -o name)
if [[ -n $leaving ]]; then
  [[ $openfga_release =~ ^[0-9a-f]{40}$ ]] || { echo "Nothing was changed: OpenFGA still runs, and openfga_release in deploy.sh does not name the release to go back to" >&2; exit 1; }
  pods=$(k get pods -l app=api -o json)
  names=$(jq -r '[.items[].spec.containers[0].envFrom[]?.configMapRef.name // empty] | unique[]' <<< "$pods")
  for name in $names; do
    settings=$(k get configmap "$name" -o json)
    jq -e '.data | (has("OPENFGA_URL") | not) or .AUTHZ_MODE == "postgres"' <<< "$settings" >/dev/null ||
      { echo "Nothing was changed: an API copy that runs does not let Postgres decide permissions (README, Take OpenFGA away)" >&2; exit 1; }
  done
fi
stop_other plugin-source plugins
kubectl apply --server-side --field-manager=deploy.sh -f "$source/app/namespace.yaml"
kubectl create namespace unset-edge --dry-run=client -o yaml | kubectl apply --server-side --field-manager=deploy.sh -f -
if [[ -n $leaving ]]; then kubectl apply --server-side --field-manager=deploy.sh -f "$source/openfga-leaving.yaml"; fi
./secrets.sh
render
# Applying a release removes nothing. A release without the graph worker, whose work its API does, must not run beside one.
if ! grep -q "name: graph-worker$" "$tree/app.yaml"; then
  k delete deployment/graph-worker --ignore-not-found --cascade=foreground --wait
  k delete networkpolicy/graph-worker --ignore-not-found
fi
# Nor may the plugin worker, which no release that this script deploys has. Events still in its stream are dropped.
k delete deployment/plugin-worker --ignore-not-found --cascade=foreground --wait
k delete networkpolicy/plugin-worker secret/plugin-worker --ignore-not-found
# A release from before search keeps neither its pods nor their way to the internet.
search=()
if grep -q "name: searxng$" "$tree/app.yaml"; then
  search=(deployment/smokescreen deployment/searxng)
else
  k delete deployment/searxng deployment/smokescreen --ignore-not-found --cascade=foreground --wait
  k delete service/searxng service/smokescreen networkpolicy/searxng networkpolicy/smokescreen --ignore-not-found
fi
if ! grep -q "name: mailpit-outside$" "$tree/app.yaml"; then k delete networkpolicy/mailpit-outside --ignore-not-found; fi
# First, so that a cluster whose edge had this in its other rule is not closed for a moment.
if [[ -z $restore ]]; then phase open; fi
phase config
phase data
k wait --for=condition=Ready cluster.postgresql.cnpg.io/postgres cluster.postgresql.cnpg.io/plc-db cluster.postgresql.cnpg.io/ozone-db --timeout=900s
rolled_out deployment/valkey statefulset/valkey-queue statefulset/rustfs deployment/mailpit
# A release from before the backup leaves it as it is, and has no health answer that `attention` can ask.
if grep -q "name: rustfs-backup$" "$tree/app.yaml"; then
  rolled_out statefulset/rustfs-backup
  job backup-store
else
  k delete cronjob/attention --ignore-not-found
fi

phase identity
rolled_out deployment/plc statefulset/pds deployment/handle-dns
kubectl -n unset-edge rollout status daemonset/traefik --timeout=600s
# The PDS serves the lexicons itself, and sign-in reads its permissions there, so a commit that changes them publishes.
lexicons=$(git -C "$root" rev-parse "$commit:packages/lexicons/lexicons/sh/unset")
if [[ $(id LEXICONS) != "$lexicons" ]]; then
  files=$tree/lexicons
  # File names carry the path, because a ConfigMap has no folders.
  mkdir -p "$files/flat"
  (cd "$tree/packages/lexicons/lexicons/sh/unset" && find . -name '*.json' | while read -r file; do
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
stop_other schema schemas
# Before the migration, which can go on in the cluster when this run is cut off.
schema=$(marked schema)
if [[ -n $schema ]]; then keep "$(schema_key)" "$schema"; fi
job migrate
render
phase config
stop_other member-locks locks
phase app
rolled_out deployment/api deployment/web deployment/image-worker deployment/plugin-runner \
  statefulset/tap deployment/indexer deployment/ozone statefulset/group-host deployment/group-host-console \
  ${search[@]+"${search[@]}"}
# A copy that is replaced still finishes its requests, which a rollout does not wait for. OpenFGA goes after the last one.
# Its database, its role and its values in `material` stay (README, Take OpenFGA away).
if [[ -n $leaving ]]; then
  for ((tries = 60; ; tries--)); do
    pods=$(k get pods -l app=api -o json)
    others=$(jq --arg image "@$(release_digest "$commit" api)" '[.items[] | select(.status.phase | . != "Succeeded" and . != "Failed")
      | select(.spec.containers[0].image | endswith($image) | not)] | length' <<< "$pods")
    [[ $others != 0 ]] || break
    ((tries > 1)) || { echo "API copies of another release still run, so OpenFGA stays. Run this again once they have ended" >&2; exit 1; }
    sleep "${POLL_S:-5}"
  done
fi
k delete deployment/openfga --ignore-not-found --cascade=foreground --wait
k delete service/openfga poddisruptionbudget/openfga job/openfga-migrate job/openfga-store job/openfga-model \
  networkpolicy/openfga networkpolicy/openfga-migrate networkpolicy/openfga-setup \
  networkpolicy/openfga-leaving-api networkpolicy/openfga-leaving-postgres \
  secret/openfga secret/openfga-client secret/pg-openfga --ignore-not-found
# Again, now without what only an earlier API copy reads.
if [[ -n $leaving ]]; then ./secrets.sh; fi
cp "$tree/app.yaml" "$tree/edge.yaml" local/ # to read afterwards
echo "Deployed $commit"
