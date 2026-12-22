#!/usr/bin/env bash
# Shows from inside the running pods that the network rules hold: what each may open answers, and what it may not is
# turned away. Every closed path is also tried from a control that must get through at the same moment: a pod that is
# allowed it, a pod without limits on the same node (network-control.yaml), or this machine. A path is UNCLEAR, which
# counts as a failure, when the control gets no answer or a try ends in anything but an answer, a refusal or silence.
set -euo pipefail
. "$(dirname "$0")/cluster.sh"
cd "$(dirname "$0")"
failed=0
program=$(cat probe.ts)
running() { kubectl -n "$1" get pods -l "app=$2" --field-selector=status.phase=Running -o json | jq -r "[.items[] | select(.metadata.deletionTimestamp == null)$3][0] | \"\(.metadata.name) \(.status.hostIP)\""; }
address() { kubectl -n "${2:-unset}" get service "$1" -o jsonpath='{.spec.clusterIP}'; }
# from <app | control | here> <node, for control> <tcp|dns> <address> <port>
from() {
  local app=$1 node=$2 pod namespace=unset
  local run=(bun --no-env-file -e)
  shift 2
  if [[ $app == here ]]; then bun --no-env-file probe.ts "$@"; return; fi
  if [[ $app == control ]]; then
    pod=$(running unset-build network-control " | select(.status.hostIP == \"$node\")")
    namespace=unset-build
  else
    pod=$(running unset "$app" "")
  fi
  if [[ $app == pds ]]; then run=(node --input-type=module-typescript -e); fi
  kubectl -n "$namespace" exec "${pod% *}" -- "${run[@]}" "$program" "$@" 2>/dev/null || echo "the probe failed"
}
report() { echo "$1"; [[ $1 == ok* ]] || failed=1; }
# opens <app> <what> <tcp|dns> <address> <port>
opens() {
  local seen
  seen=$(from "$1" "" "${@:3}")
  if [[ $seen == open ]]; then report "ok      $1 -> $2: open"; else report "WRONG   $1 -> $2: $seen, not open"; fi
}
# closed <app> <what> <control> <tcp|dns> <address, or `node` for the pod's own> <port>
closed() {
  local app=$1 what=$2 control=$3 kind=$4 to=$5 port=$6 node seen through
  node=$(running unset "$app" "")
  node=${node#* }
  if [[ $to == node ]]; then to=$node; fi
  through=$(from "$control" "$node" "$kind" "$to" "$port")
  seen=$(from "$app" "" "$kind" "$to" "$port")
  if [[ $seen == open ]]; then report "WRONG   $app -> $what: open"
  elif [[ $through != open ]]; then report "UNCLEAR $app -> $what: $seen, but the control ($control) got: $through"
  elif [[ $seen == refused || $seen == silent ]]; then report "ok      $app -> $what: $seen, open to the control ($control)"
  else report "UNCLEAR $app -> $what: $seen"; fi
}

trap 'kubectl delete -f network-control.yaml --ignore-not-found --wait=false >/dev/null' EXIT
kubectl apply -f network-control.yaml >/dev/null
kubectl -n unset-build rollout status daemonset/network-control --timeout=120s >/dev/null

internet=1.1.1.1
postgres=$(address postgres-rw)
api=$(address api)
dns=$(address kube-dns kube-system)
kubernetes=$(address kubernetes default)
# The two that open no connection at all, and the PDS, whose own guard against private addresses is off.
for app in plugin-runner image-worker pds; do
  closed "$app" api web tcp "$api" 8080
  closed "$app" postgres api tcp "$postgres" 5432
  closed "$app" "Kubernetes API" control tcp "$kubernetes" 443
  closed "$app" internet control tcp "$internet" 443
  closed "$app" "its node's SSH" control tcp node 22
  closed "$app" "its node's kubelet" control tcp node 10250
  closed "$app" "its node's Kubernetes API" control tcp node 6443
  closed "$app" "its node's published ports" here tcp node 443
done
for app in plugin-runner image-worker; do
  closed "$app" "cluster DNS over UDP" control dns "$dns" 53
  closed "$app" "cluster DNS over TCP" control tcp "$dns" 53
done
opens pds "the edge" tcp "$(address edge unset-edge)" 443
opens pds mailpit tcp "$(address mailpit)" 1025
opens pds "cluster DNS over UDP" dns "$dns" 53
closed web postgres api tcp "$postgres" 5432
closed web openfga api tcp "$(address openfga)" 8080
closed web internet control tcp "$internet" 443
closed api tap indexer tcp "$(address tap)" 2480
closed api "pds, past the edge" handle-dns tcp "$(address pds)" 2583
closed api internet control tcp "$internet" 443
closed indexer openfga api tcp "$(address openfga)" 8080
closed plugin-worker postgres api tcp "$postgres" 5432
opens api "plugin runner" tcp "$(address plugin-runner)" 8080
opens api "image worker" tcp "$(address image-worker)" 8090
exit "$failed"
