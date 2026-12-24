#!/usr/bin/env bash
# Which of the nodes' ports answer from where this runs. It reports and changes nothing: the rules are the host firewall's.
#   ./exposure-test.sh                       from a client in the allowed network: 443 answers, the registry does not
#   ./exposure-test.sh outside <address>...  from anywhere else, without a kubeconfig: neither answers
# Network rules in the cluster cannot do this: a NodePort's caller arrives with a node's own address, and the edge
# accepts every address that is not a pod's.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
failed=0
# port <address> <port> <open|closed> <what>
port() {
  local seen
  seen=$(bun --no-env-file "$here/probe.ts" tcp "$1" "$2")
  case $3-$seen in
    open-open | closed-refused | closed-silent) echo "ok      $4 on $1: $seen" ;;
    *-open | *-refused | *-silent) echo "WRONG   $4 on $1: $seen, not $3"; failed=1 ;;
    *) echo "UNCLEAR $4 on $1: $seen"; failed=1 ;;
  esac
}
if [[ ${1:-} == outside ]]; then
  shift
  [[ $# -gt 0 ]] || { echo "Name the nodes' addresses" >&2; exit 1; }
  for node in "$@"; do
    port "$node" 443 closed "the site"
    port "$node" 30500 closed "the registry"
  done
  echo "From outside, silence also follows from a wrong address: check that these are the nodes'."
  exit "$failed"
fi
. "$here/cluster.sh"
# On its own line: a command that fails inside the list of a `for` would leave it empty and stop nothing.
nodes=$(kubectl get nodes -o jsonpath='{.items[*].status.addresses[?(@.type=="InternalIP")].address}{" "}{.items[*].status.addresses[?(@.type=="ExternalIP")].address}')
[[ $nodes == *[0-9]* ]] || { echo "The cluster named no node, so nothing was tested" >&2; exit 1; }
for node in $nodes; do
  if ! [[ $node =~ ^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.) ]]; then
    echo "WRONG   the node address $node is not a private one"
    failed=1
  fi
  if [[ ${1:-} != registry ]]; then port "$node" 443 open "the site"; fi
  port "$node" 30500 closed "the registry"
done
exit "$failed"
