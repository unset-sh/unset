#!/usr/bin/env bash
# Shows that slow and refused statements leave no text or values in the database logs, where a role's password verifier
# could appear. It does not cover a crash, whose log entry holds the statement (README, Check it).
# Sends each server a slow statement, one with a bound value and a refused ALTER ROLE for a role that does not exist,
# all with a made-up verifier, and looks for it in the pods' and the operator's logs. It changes no role and no data.
set -euo pipefail
. "$(dirname "$0")/cluster.sh"
failed=0
start=$(date -u +%Y-%m-%dT%H:%M:%SZ)
mark="made-up-$RANDOM$RANDOM"
for cluster in postgres plc-db; do
  pod=$(kubectl -n unset get cluster.postgresql.cnpg.io "$cluster" -o jsonpath='{.status.currentPrimary}')
  kubectl -n unset exec -i "$pod" -c postgres -- psql -XAtq > /dev/null 2>&1 <<SQL || true
SELECT pg_sleep(1.2), 'SCRAM-SHA-256\$slow-$mark';
SELECT pg_sleep(1.2), \$1 \\bind 'SCRAM-SHA-256\$bound-$mark' \\g
ALTER ROLE no_such_role_$RANDOM PASSWORD 'SCRAM-SHA-256\$refused-$mark';
SQL
  sleep 3
  # The refused statement's error must be there, or an empty search would prove nothing.
  if ! kubectl -n unset logs "$pod" -c postgres --since-time="$start" | grep -q 'no_such_role_.*does not exist'; then
    echo "UNCLEAR $cluster: the refused statement is not in the log"
    failed=1
  elif found=$(kubectl -n unset logs "$pod" -c postgres --since-time="$start" | grep -oE "(slow|bound|refused)-$mark" | sort -u) && [[ -n $found ]]; then
    echo "WRONG   $cluster: the log holds the value of these statements:" ${found//-$mark/}
    failed=1
  else
    echo "ok      $cluster: the error is in the log, without the statement or its values"
  fi
done
if kubectl -n cnpg-system logs deployment/cnpg-controller-manager --since-time="$start" | grep -q -- "$mark"; then
  echo "WRONG   the operator's log holds a value"
  failed=1
else
  echo "ok      operator: no value in its log"
fi
exit "$failed"
