#!/usr/bin/env bash
# Shows, once public-egress.yaml is applied, that its four services reach the internet over https and nothing of the home
# network or the cluster by that rule. Changes nothing but the control pods it removes again.
#   ./public-egress-test.sh <address>:<port>...
# Name what must stay closed and answers from the nodes: the router, another machine, the network's own public address.
set -euo pipefail
. "$(dirname "$0")/cluster.sh"
cd "$(dirname "$0")"
if [[ $# == 0 ]]; then echo "Name at least one address and port of the home network" >&2; exit 1; fi
if [[ -z $(kubectl -n unset get networkpolicy/public-egress --ignore-not-found -o name) ]]; then
  echo "public-egress.yaml is not applied, so there is nothing to test" >&2
  exit 1
fi
. ./paths.sh

internet=1.1.1.1
kubernetes=$(address kubernetes default)
for app in api group-host ozone pds; do
  opens "$app" "internet over https" tcp "$internet" 443
  closed "$app" "internet over http" control tcp "$internet" 80
  closed "$app" "Kubernetes API" control tcp "$kubernetes" 443
  closed "$app" "its node's SSH" control tcp node 22
  closed "$app" "its node's kubelet" control tcp node 10250
  closed "$app" "its node's published ports" here tcp node 443
  for home in "$@"; do closed "$app" "$home" control tcp "${home%:*}" "${home##*:}"; done
done
closed group-host "the edge" api tcp "$(address edge unset-edge)" 443
exit "$failed"
