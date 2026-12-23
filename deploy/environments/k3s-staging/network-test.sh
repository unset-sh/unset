#!/usr/bin/env bash
# Shows from inside the running pods that the network rules hold: what each may open answers, and what it may not is
# turned away. How it asks is in paths.sh.
set -euo pipefail
. "$(dirname "$0")/cluster.sh"
cd "$(dirname "$0")"
. ./paths.sh

internet=1.1.1.1
# Who reads the public records from Tap: the API while the indexer is not started (index-in-api/).
indexers=$(kubectl -n unset get deployment/indexer -o jsonpath='{.spec.replicas}')
# With this rule four services may reach the internet, which public-egress-test.sh looks at.
public=$(kubectl -n unset get networkpolicy/public-egress --ignore-not-found -o name)
no_internet() {
  if [[ -n $public && $1 =~ ^(api|group-host|ozone|pds)$ ]]; then return; fi
  closed "$1" internet control tcp "$internet" 443
}
postgres=$(address postgres-rw)
api=$(address api)
dns=$(address kube-dns kube-system)
kubernetes=$(address kubernetes default)
# The two that open no connection at all, the PDS and Ozone, whose own guards against private addresses are off, and
# SearXNG, whose picture proxy has no such guard.
for app in plugin-runner image-worker pds ozone searxng; do
  closed "$app" api web tcp "$api" 8080
  closed "$app" postgres api tcp "$postgres" 5432
  closed "$app" "Kubernetes API" control tcp "$kubernetes" 443
  no_internet "$app"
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
opens ozone "the edge" tcp "$(address edge unset-edge)" 443
opens ozone pds tcp "$(address pds)" 2583
opens ozone "its database" tcp "$(address ozone-db-rw)" 5432
closed ozone mailpit pds tcp "$(address mailpit)" 1025
closed api "ozone's database" ozone tcp "$(address ozone-db-rw)" 5432
no_internet group-host
no_internet group-host-console
closed group-host pds handle-dns tcp "$(address pds)" 2583
closed group-host api web tcp "$api" 8080
opens group-host plc tcp "$(address plc)" 2582
closed group-host-console plc group-host tcp "$(address plc)" 2582
opens group-host-console "group host" tcp "$(address group-host)" 2600
closed web "group host" group-host-console tcp "$(address group-host)" 2600
closed web ozone api tcp "$(address ozone)" 3000
closed web postgres api tcp "$postgres" 5432
no_internet web
if [[ $indexers == 0 ]]; then
  opens api tap tcp "$(address tap)" 2480
  closed web tap api tcp "$(address tap)" 2480
else
  opens indexer tap tcp "$(address tap)" 2480
  closed api tap indexer tcp "$(address tap)" 2480
fi
closed api "pds, past the edge" handle-dns tcp "$(address pds)" 2583
no_internet api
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
pinging=(api web handle-dns plugin-runner image-worker)
if [[ $indexers != 0 ]]; then pinging+=(indexer); fi
for app in "${pinging[@]}"; do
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
if [[ -n $public ]]; then app_rules+=(public-egress.yaml); fi
if [[ -n $(kubectl -n unset get secret mail-relay --ignore-not-found -o name) ]]; then app_rules+=(mail/network.yaml); fi
known unset "${app_rules[@]}"
known unset-edge edge/network.yaml
exit "$failed"
