# Sourced by network-test.sh and public-egress-test.sh, after cluster.sh and from this folder: asks from inside the running
# pods which paths are open. Every closed path is also tried from a control that must get through at the same moment: a
# pod that is allowed it, a pod without limits on the same node (network-control.yaml), or this machine. A path is
# UNCLEAR, which counts as a failure, when the control gets no answer or a try ends in anything but an answer, a refusal
# or silence. The caller ends with `exit "$failed"`.
# shellcheck shell=bash
failed=0
program=$(cat probe.ts)
python_program=$(cat probe.py)
running() { kubectl -n "$1" get pods -l "app=$2" --field-selector=status.phase=Running -o json | jq -r "[.items[] | select(.metadata.deletionTimestamp == null)$3][0] | \"\(.metadata.name) \(.status.hostIP)\""; }
address() { kubectl -n "${2:-unset}" get service "$1" -o jsonpath='{.spec.clusterIP}'; }
# from <app | control | here> <node, for control> <tcp|dns|ping> <address> <port>
from() {
  local app=$1 node=$2 pod namespace=unset program=$program
  local run=(bun --no-env-file -e)
  shift 2
  # Without an address the probe would ask its own pod.
  if [[ -z $2 ]]; then echo "no address"; return; fi
  if [[ $app == here ]]; then bun --no-env-file probe.ts "$@"; return; fi
  if [[ $app == control ]]; then
    pod=$(running unset-build network-control " | select(.status.hostIP == \"$node\")")
    namespace=unset-build
  else
    pod=$(running unset "$app" "")
  fi
  if [[ $app =~ ^(pds|ozone|group-host|group-host-console)$ ]]; then run=(node --input-type=module-typescript -e); fi
  if [[ $app == searxng ]]; then run=(python3 -c) program=$python_program; fi
  kubectl -n "$namespace" exec "${pod% *}" -- "${run[@]}" "$program" "$@" 2>/dev/null || echo "the probe failed"
}
report() { echo "$1"; [[ $1 == ok* ]] || failed=1; }
# opens <app> <what> <tcp|dns|ping> <address> <port>
opens() {
  local seen
  seen=$(from "$1" "" "${@:3}")
  if [[ $seen == open ]]; then report "ok      $1 -> $2: open"; else report "WRONG   $1 -> $2: $seen, not open"; fi
}
# closed <app> <what> <control> <tcp|dns|ping|proxy> <address, or `node` for the pod's own> <port>
# `proxy`: SearXNG asks Smokescreen for the address (probe.py), and the control opens it itself.
closed() {
  local app=$1 what=$2 control=$3 kind=$4 to=$5 port=$6 node seen through
  node=$(running unset "$app" "")
  node=${node#* }
  if [[ $to == node ]]; then to=$node; fi
  through=$(from "$control" "$node" "${kind/proxy/tcp}" "$to" "$port")
  seen=$(from "$app" "" "$kind" "$to" "$port")
  if [[ $seen == open ]]; then report "WRONG   $app -> $what: open"
  elif [[ $through != open ]]; then report "UNCLEAR $app -> $what: $seen, but the control ($control) got: $through"
  elif [[ $seen == refused || $seen == silent ]]; then report "ok      $app -> $what: $seen, open to the control ($control)"
  else report "UNCLEAR $app -> $what: $seen"; fi
}

trap 'kubectl delete -f network-control.yaml --ignore-not-found --wait=false >/dev/null' EXIT
kubectl apply -f network-control.yaml >/dev/null
kubectl -n unset-build rollout status daemonset/network-control --timeout=120s >/dev/null
