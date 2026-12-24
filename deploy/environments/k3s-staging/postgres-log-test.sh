#!/usr/bin/env bash
# Shows that slow and refused statements leave no text or values in the database logs, where a role's password verifier
# or a member's DID could appear. It does not cover a crash, whose log entry holds the statement (README, Check it).
# Sends each server a slow statement, one with a bound value, a refused ALTER ROLE for a role that does not exist, all
# with a made-up verifier, and an insert refused for a key that is taken, with a made-up DID. It looks for them in the
# pods' and the operator's logs. It changes no role and no data: the insert's table is a temporary one.
set -euo pipefail
. "$(dirname "$0")/cluster.sh"
failed=0
start=$(date -u +%Y-%m-%dT%H:%M:%SZ)
mark="made-up-$RANDOM$RANDOM"
for cluster in postgres plc-db; do
  pod=$(kubectl -n unset get cluster.postgresql.cnpg.io "$cluster" -o jsonpath='{.status.currentPrimary}')
  # At this setting psql names an error by its SQLSTATE alone, so no value reaches this output.
  errors=$(kubectl -n unset exec -i "$pod" -c postgres -- psql -XAtq -v VERBOSITY=sqlstate 2>&1 > /dev/null <<SQL || true
SELECT pg_sleep(1.2), 'SCRAM-SHA-256\$slow-$mark';
SELECT pg_sleep(1.2), \$1 \\bind 'SCRAM-SHA-256\$bound-$mark' \\g
ALTER ROLE no_such_role_$RANDOM PASSWORD 'SCRAM-SHA-256\$refused-$mark';
CREATE TEMPORARY TABLE taken (did text PRIMARY KEY);
INSERT INTO taken VALUES ('did:plc:key-$mark');
INSERT INTO taken VALUES ('did:plc:key-$mark');
DO \$\$ BEGIN RAISE LOG 'control-$mark'; END \$\$;
SQL
  )
  refused=$(grep -oE '(ERROR|FATAL): +[0-9A-Z]{5}$' <<< "$errors" | grep -oE '[0-9A-Z]{5}$' | xargs || true)
  sleep 3
  # No such role, then the taken key, and nothing else: a statement that failed for another reason would test nothing.
  if [[ $refused != "42704 23505" ]]; then
    echo "UNCLEAR $cluster: it refused ${refused:-nothing}, not 42704 and 23505"
    failed=1
    continue
  fi
  # Read whole before it is searched: a log that could not be read must not count as one without the values.
  if ! lines=$(kubectl -n unset logs "$pod" -c postgres --since-time="$start"); then
    echo "UNCLEAR $cluster: its log could not be read"
    failed=1
    continue
  fi
  # The line asked for at a level that is logged must be there, or an empty search would prove nothing.
  if ! grep -q -- "control-$mark" <<< "$lines"; then
    echo "UNCLEAR $cluster: the line it should hold is not in the log"
    failed=1
  elif found=$(grep -oE "(slow|bound|refused|key)-$mark" <<< "$lines" | sort -u) && [[ -n $found ]]; then
    echo "WRONG   $cluster: the log holds the value of these statements:" ${found//-$mark/}
    failed=1
  else
    echo "ok      $cluster: no statement, value or refused key is in the log"
  fi
done
if ! lines=$(kubectl -n cnpg-system logs deployment/cnpg-controller-manager --since-time="$start"); then
  echo "UNCLEAR operator: its log could not be read"
  failed=1
elif grep -q -- "$mark" <<< "$lines"; then
  echo "WRONG   the operator's log holds a value"
  failed=1
else
  echo "ok      operator: no value in its log"
fi
exit "$failed"
