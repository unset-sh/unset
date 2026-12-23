#!/usr/bin/env bash
# Whether OpenFGA holds exactly what Postgres decides from, asked while nothing can change it: the last look before
# OpenFGA leaves (README, Take OpenFGA away). Run it on the release with OpenFGA, and deploy only when it exits 0:
#   ./compare-openfga.sh && ./deploy.sh
# The site is away meanwhile: a minute or two, and up to 20 minutes after somebody deleted their account. However it
# ends, the site is started again. It takes the deploy-lock, so no deployment starts under it.
set -euo pipefail
. "$(dirname "$0")/cluster.sh"
cd "$(dirname "$0")"
k() { kubectl -n unset "$@"; }
poll=${POLL_S:-5}
wait_s=${WAIT_S:-3600}

[[ -n $(k get deployment/openfga --ignore-not-found -o name) ]] || { echo "Nothing was changed: this cluster has no OpenFGA to compare" >&2; exit 1; }
database=$(k get configmap ids --ignore-not-found -o json | jq -r '.data.PG_DATABASE // "unset"')
primary=$(k get pods -l cnpg.io/cluster=postgres,cnpg.io/instanceRole=primary -o name)
# While the API reads the public records, the indexer is not started and stays that way (index-in-api/).
api_reads=$(k get deployment/api -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="TAP_URL")].name}')
for each in api web indexer; do
  declare "copies_$each=$(k get "deployment/$each" -o jsonpath='{.spec.replicas}')"
  copies=copies_$each
  [[ ${!copies} -gt 0 || ($each == indexer && -n $api_reads) ]] || { echo "Nothing was changed: $each does not run. Start it first: ./cluster.sh kubectl -n unset scale deployment/$each --replicas=<copies>" >&2; exit 1; }
done
k create configmap deploy-lock --from-literal=deploying=compare-openfga --from-literal=since="$(date -u +%FT%TZ)" >/dev/null || {
  echo "Another deployment runs, or one was cut off (deploy-lock); nothing was changed" >&2
  exit 1
}
# shellcheck disable=SC2329 # the trap calls it
again() {
  local each copies
  for each in api web indexer; do
    copies=copies_$each
    k scale "deployment/$each" --replicas="${!copies}" >/dev/null || echo "Start $each by hand, with ${!copies} copies" >&2
  done
  k delete configmap deploy-lock >/dev/null
}
trap again EXIT

k scale deployment/web --replicas=0 >/dev/null
k scale deployment/indexer --replicas=0 >/dev/null
# The API finishes what is queued. A page that stays waits for its member or their PDS. A deletion must not: Postgres
# refuses at once what OpenFGA still allows. The API looks at one again after 15 minutes, but only hourly or as it starts.
echo "Waiting for page changes and deletions to finish"
end=$((SECONDS + wait_s))
before=-1
restarted=""
while :; do
  read -r pages erasures due < <(k exec "$primary" -c postgres -- psql -XAt -F ' ' -d "$database" -c \
    "SELECT (SELECT count(*) FROM appview.page_change), count(*), count(*) FILTER (WHERE next_at <= now()) FROM app.erasure_pending" </dev/null)
  if [[ $erasures == 0 && ($pages == 0 || $pages == "$before") ]]; then break; fi
  if ((SECONDS >= end)); then
    echo "Do not switch: after $wait_s s, $erasures deletions are still pending. Run this again later" >&2
    exit 1
  fi
  if [[ $erasures != 0 && $due == "$erasures" && -z $restarted ]]; then
    k rollout restart deployment/api >/dev/null
    k rollout status deployment/api --timeout=300s >/dev/null
    restarted=yes
  fi
  before=$pages
  sleep $((poll * 4))
done
[[ $pages == 0 ]] || echo "$pages pages wait for their member or their PDS; they may show up below"

k scale deployment/api --replicas=0 >/dev/null
# Finished pods of an earlier comparison carry the same label and don't count.
until [[ -z $(k get pods -l app=api --field-selector='status.phase!=Succeeded,status.phase!=Failed' -o name) ]]; do sleep 1; done
# The API's own pod with another command, so its settings, Secrets and network rules. A new pod can start before its
# network rules are in force, so it gets a few tries. The image has no shell and needs none.
k delete job authz-compare --ignore-not-found --wait >/dev/null
k get deployment/api -o json | jq '.spec.template | {apiVersion: "batch/v1", kind: "Job", metadata: {name: "authz-compare"},
  spec: {backoffLimit: 3, activeDeadlineSeconds: 900, template: {metadata: {labels: .metadata.labels}, spec: (.spec
    | .restartPolicy = "Never" | del(.topologySpreadConstraints)
    | .containers[0] |= (del(.readinessProbe, .livenessProbe, .startupProbe, .lifecycle, .ports)
      | .args = ["src/libs/openfga/compare-cli.ts"]))}}}' | k create -f - >/dev/null
# One answer is enough, whatever it is; without one, the Job tries again.
answer=""
while [[ -z $answer ]]; do
  ended=$(k get job authz-compare -o jsonpath='{.status.succeeded}{.status.conditions[?(@.type=="Failed")].type}')
  said=$(k logs -l batch.kubernetes.io/job-name=authz-compare --tail=5 --ignore-errors 2>/dev/null || true)
  answer=$(grep -E '^\{"(missing|erasuresPending)"' <<< "$said" | tail -1 || true)
  [[ -z $ended ]] || break
  [[ -n $answer ]] || sleep "$poll"
done
k delete job authz-compare --ignore-not-found >/dev/null
case $answer in
  '{"missing":{},"extra":{}}')
    echo "OpenFGA and Postgres hold the same, $(date -u +%FT%TZ)"
    exit 0
    ;;
  "")
    echo "Could not compare, so do not switch" >&2
    echo "$said" >&2
    ;;
  *)
    echo "Do not switch: they differ. Explain every row first (README, Take OpenFGA away)" >&2
    echo "$answer" >&2
    ;;
esac
exit 1
