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
python_program=$(cat probe.py)
running() { kubectl -n "$1" get pods -l "app=$2" --field-selector=status.phase=Running -o json | jq -r "[.items[] | select(.metadata.deletionTimestamp == null)$3][0] | \"\(.metadata.name) \(.status.hostIP)\""; }
address() { kubectl -n "${2:-unset}" get service "$1" -o jsonpath='{.spec.clusterIP}'; }
# from <app | control | here> <node, for control> <tcp|dns|ping> <address> <port>
from() {
  local app=$1 node=$2 pod namespace=unset program=$program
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

internet=1.1.1.1
postgres=$(address postgres-rw)
api=$(address api)
dns=$(address kube-dns kube-system)
kubernetes=$(address kubernetes default)
# The two that open no connection at all, the PDS, whose own guard against private addresses is off, and SearXNG, whose
# picture proxy has no such guard.
for app in plugin-runner image-worker pds searxng; do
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
closed web internet control tcp "$internet" 443
closed api tap indexer tcp "$(address tap)" 2480
closed api "pds, past the edge" handle-dns tcp "$(address pds)" 2583
closed api internet control tcp "$internet" 443
opens api "plugin runner" tcp "$(address plugin-runner)" 8080
opens api "image worker" tcp "$(address image-worker)" 8090
opens api mailpit tcp "$(address mailpit)" 1025
opens api searxng tcp "$(address searxng)" 8080
closed web searxng api tcp "$(address searxng)" 8080
closed api smokescreen searxng tcp "$(address smokescreen)" 4750
opens searxng "internet, through Smokescreen" proxy "$internet" 443
closed searxng "api, through Smokescreen" web proxy "$api" 8080
closed searxng "Kubernetes API, through Smokescreen" control proxy "$kubernetes" 443
closed searxng "its node's kubelet, through Smokescreen" control proxy node 10250
# K3s lets echo requests through whatever the rules say, so the pods themselves must not be able to send any.
for app in api web indexer handle-dns plugin-runner image-worker; do
  closed "$app" "internet by ping" control ping "$internet" 0
done
for namespace in unset unset-edge; do
  able=$(kubectl -n "$namespace" get pods --field-selector=status.phase=Running -o json |
    jq -r '.items[] | select(any(.spec.securityContext.sysctls[]?; .name == "net.ipv4.ping_group_range" and .value == "1 0") | not) | .metadata.name')
  if [[ -z $able ]]; then report "ok      every pod of $namespace is set up without ping"; fi
  for pod in $able; do report "WRONG   $pod in $namespace can send pings"; done
done

# deploy.sh applies rules and removes none, so a rule that this commit no longer has would go on opening its path.
rules() {
  bun --no-env-file -e '
    for (const file of process.argv.slice(1))
      for (const each of [Bun.YAML.parse(await Bun.file(file).text())].flat())
        if (each?.kind === "NetworkPolicy") console.log(each.metadata.name);' "$@" | sort
}
# known <namespace> <file>...
known() {
  local namespace=$1 written running difference
  shift
  written=$(rules "$@")
  running=$(kubectl -n "$namespace" get networkpolicies -o json | jq -r '.items[].metadata.name' | sort)
  difference=$(comm -3 <(echo "$written") <(echo "$running") | tr -d '\t' | tr '\n' ' ')
  if [[ -z $written ]]; then report "UNCLEAR $namespace: no rule found in the files"
  elif [[ -z $difference ]]; then report "ok      $namespace has the rules of the files and no other"
  else report "WRONG   $namespace: only in the files or only in the cluster: $difference"; fi
}
app_rules=(app/network.yaml)
if [[ -n $(kubectl -n unset get deployment/openfga --ignore-not-found -o name) ]]; then app_rules+=(openfga-leaving.yaml); fi
if [[ -n $(kubectl -n unset get secret mail-relay --ignore-not-found -o name) ]]; then app_rules+=(mail/network.yaml); fi
known unset "${app_rules[@]}"
known unset-edge edge/network.yaml
exit "$failed"
