#!/usr/bin/env bash
# Shows from inside the running pods that the network rules hold: what each may open answers, and what it may not is
# refused. A refusal alone proves little, so every pod also shows one path that works, where it has one.
set -euo pipefail
export KUBECONFIG="${KUBECONFIG:?Set KUBECONFIG to the file for this cluster}"
failed=0
address() { kubectl -n "${2:-unset}" get service "$1" -o jsonpath='{.spec.clusterIP}'; }
# check <workload> <open|refused> <what> <address> <port>
check() {
  local seen
  seen=$(kubectl -n unset exec "deploy/$1" -- bun --no-env-file -e '
    const [host, port] = process.argv.slice(-2);
    const socket = require("node:net").connect({ host, port: Number(port) });
    const end = (word) => { console.log(word); process.exit(0); };
    socket.on("connect", () => end("open")).on("error", () => end("refused"));
    setTimeout(() => end("refused"), 3000);' "$4" "$5")
  if [[ $seen == "$2" ]]; then echo "ok    $1 -> $3: $seen"; else echo "WRONG $1 -> $3: $seen, not $2"; failed=1; fi
}
# The node a workload runs on. NetworkPolicy does not promise to hold between a pod and its own node, so it is tried here.
own_node() { kubectl -n unset get pods -l "app=$1" -o jsonpath='{.items[0].status.hostIP}'; }
internet=1.1.1.1
postgres=$(address postgres-rw)
check plugin-runner refused "api" "$(address api)" 8080
check plugin-runner refused postgres "$postgres" 5432
check plugin-runner refused "cluster DNS" "$(address kube-dns kube-system)" 53
check plugin-runner refused "Kubernetes API" "$(address kubernetes default)" 443
check plugin-runner refused internet "$internet" 443
check image-worker refused api "$(address api)" 8080
check image-worker refused internet "$internet" 443
for closed in plugin-runner image-worker; do
  node=$(own_node "$closed")
  check "$closed" refused "its node's SSH" "$node" 22
  check "$closed" refused "its node's kubelet" "$node" 10250
  check "$closed" refused "its node's Kubernetes API" "$node" 6443
  check "$closed" refused "its node's published ports" "$node" 443
done
check web open api "$(address api)" 8080
check web refused postgres "$postgres" 5432
check web refused openfga "$(address openfga)" 8080
check web refused internet "$internet" 443
check api open postgres "$postgres" 5432
check api refused tap "$(address tap)" 2480
check api refused "pds, past the edge" "$(address pds)" 2583
check api refused internet "$internet" 443
check indexer open tap "$(address tap)" 2480
check indexer refused openfga "$(address openfga)" 8080
check api open "plugin runner" "$(address plugin-runner)" 8080
check plugin-worker refused postgres "$postgres" 5432
exit "$failed"
