#!/usr/bin/env bash
# The one cluster these scripts may touch. Each of them sources this before anything else, and it stops them unless
# KUBECONFIG and the cluster it leads to are the ones recorded in local/cluster (not in Git).
#   ./cluster.sh pin <context>   once: records that context and the cluster's identity, after you have checked it
#   ./cluster.sh                 checks, and prints the kubeconfig's full path and the context
#   ./cluster.sh kubectl <...>   checks, and runs one kubectl command there: for everything done by hand
# A cluster is known by the UID of its kube-system namespace, which it keeps for life and no other cluster shares.
set -euo pipefail

cluster_stop() {
  echo "Nothing was changed: $1" >&2
  exit 1
}
cluster_file="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/local/cluster"
cluster_context=""

# Every call names its file and context, so neither a later cd nor another current-context can redirect it.
kubectl() { command kubectl --kubeconfig "$KUBECONFIG" --context "$cluster_context" "$@"; }
cluster_uid() { kubectl get namespace kube-system --request-timeout=15s -o jsonpath='{.metadata.uid}'; }

[[ -n ${KUBECONFIG:-} ]] || cluster_stop "set KUBECONFIG to the file for this cluster"
[[ $KUBECONFIG != *:* ]] || cluster_stop "KUBECONFIG must name one file"
[[ -f $KUBECONFIG ]] || cluster_stop "KUBECONFIG names no file: $KUBECONFIG"
KUBECONFIG="$(cd "$(dirname "$KUBECONFIG")" && pwd)/$(basename "$KUBECONFIG")"
export KUBECONFIG

if [[ ${BASH_SOURCE[0]} == "$0" && ${1:-} == pin ]]; then
  cluster_context=${2:-}
  [[ -n $cluster_context ]] || cluster_stop "name the context: ./cluster.sh pin <context>"
  [[ ! -e $cluster_file ]] || cluster_stop "local/cluster already names a cluster"
  uid=$(cluster_uid) || cluster_stop "the cluster did not answer"
  [[ -n $uid ]] || cluster_stop "the cluster did not say who it is"
  mkdir -p "$(dirname "$cluster_file")"
  printf 'CONTEXT=%s\nUID=%s\n' "$cluster_context" "$uid" > "$cluster_file"
  echo "Recorded $cluster_context, with these nodes:"
  kubectl get nodes -o name
  exit 0
fi

[[ -f $cluster_file ]] || cluster_stop "no cluster is recorded here; run ./cluster.sh pin <context> first"
cluster_context=$(sed -n 's/^CONTEXT=//p' "$cluster_file")
cluster_expected=$(sed -n 's/^UID=//p' "$cluster_file")
[[ -n $cluster_context && -n $cluster_expected ]] || cluster_stop "local/cluster is incomplete"
cluster_seen=$(cluster_uid) || cluster_stop "the cluster did not answer"
[[ $cluster_seen == "$cluster_expected" ]] || cluster_stop "KUBECONFIG leads to another cluster than the one in local/cluster"

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  case ${1:-} in
    "") printf '%s\n%s\n' "$KUBECONFIG" "$cluster_context" ;;
    kubectl) "$@" ;;
    *) cluster_stop "cluster.sh knows pin <context> and kubectl <...>" ;;
  esac
fi
