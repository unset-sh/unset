#!/usr/bin/env bash
# Puts a whole backup set back (README, Restore from the backup), in the one order that lets nobody in too early:
#   ./restore.sh start <name> [day]  closes the edge, stops what writes, takes the last list of deleted accounts, loads
#                                    the set into new databases and volumes beside the old, and then switches to them
#   ./deploy.sh <commit>             starts everything on them, with the edge still closed
#   ./restore.sh open                checks what must hold, and opens the edge. Once it says that it opens, only this goes on
#   ./restore.sh back                before `open`: goes back to the old databases and volumes; then deploy.sh and open
# Whatever fails or cannot be read stops it, and the site stays closed. Nothing old is deleted. <name>, such as r1, ends
# the new databases' names. A `start` that broke off is started again with another name, or, once it says that it
# switches, with the same one. What may be done at which step is in restore-state.sh, which deploy.sh asks too.
#   ./restore.sh start-lost <name> [day]   instead of `start` when the database is lost, which only you can say. What stands
#                                    in its place now, such as a new cluster's, is not asked for anything. Who was deleted
#                                    since the newest list that names somebody comes back, and who closed their page since
#                                    the backup has it open again.
# RESTORE_WITHOUT_KEYS=yes opens although the API's keys do not open every sealed value that came back.
set -euo pipefail
. "$(dirname "$0")/cluster.sh"
cd "$(dirname "$0")"
# shellcheck source=restore-state.sh
. ./restore-state.sh
k() { kubectl -n unset "$@"; }
e() { kubectl -n unset-edge "$@"; }
stop() { echo "$*" >&2; exit 1; }
claims="data-pds-0 data-group-host-0 data-rustfs-0"
# Each migration that an earlier API cannot run on, oldest first: the value `unset.sh/schema` has had in the API's manifest.
schemas="20261223175205 20261224082000 20261224084000"
# Every CronJob of app/backup.yaml. All are paused from before anything is loaded until `open` has checked everything: a list of deleted
# accounts that is read from a database half put back must never be the newest one.
backups="databases pds group-host rustfs prune deletions"
jobs="restore-unset restore-plc restore-ozone restore-pds restore-group-host restore-rustfs"

# --- What is kept in the ConfigMap `restore`
read_state() { restore=$(k get configmap restore -o json) || stop "Could not read how far the restore is; stopped"; }
kept() { jq -r --arg key "$1" '.data[$key] // empty' <<< "$restore"; }
keep() {
  k patch configmap restore --type=merge -p "$(jq -n --arg key "$1" --arg value "$2" '{data: {($key): $value}}')" >/dev/null
  read_state
}

# --- Jobs
# backup/restore.yaml names ConfigMaps and the API's image as app/ does. This puts in what deploy.sh made of them.
print_jobs() {
  local name hashed image names=()
  for name in backup backup-files postgres-client release; do
    hashed=$(grep -oE "^  name: $name-[a-z0-9]{10}$" local/app.yaml | cut -d ' ' -f 4 || :)
    [[ $(wc -w <<< "$hashed") -eq 1 ]] || stop "local/app.yaml has no single ConfigMap $name"
    names+=(-e "s/configMapRef: { name: $name }/configMapRef: { name: $hashed }/g" -e "s/configMap: { name: $name }/configMap: { name: $hashed }/g")
  done
  image=$(grep -oE "[^ ]+/unset/api@sha256:[0-9a-f]{64}" local/app.yaml | sort -u)
  [[ $(wc -w <<< "$image") -eq 1 ]] || stop "local/app.yaml has no single image of the API"
  sed "${names[@]}" -e "s|unset/api:release|$image|" backup/restore.yaml > local/restore.yaml
}
# The documents of local/restore.yaml of this kind, or this Job alone.
part() {
  awk -v want="$1" 'BEGIN { RS = "---\n"; ORS = "" } $0 ~ "kind: " want "\n" || $0 ~ "\n  name: " want "\n" { print "---\n" $0 }' local/restore.yaml
}
# Waits for Jobs until each has ended, for <seconds> at most, and says what a failed one said.
ended() {
  local seconds=$1 name end failed=""
  shift
  end=$((SECONDS + seconds))
  for name in "$@"; do
    until [[ -n $(k get job "$name" -o jsonpath='{.status.succeeded}{.status.conditions[?(@.type=="Failed")].type}') ]]; do
      ((SECONDS < end)) || { echo "Job $name did not end in time" >&2; return 1; }
      sleep "${POLL_S:-3}"
    done
    if [[ $(k get job "$name" -o jsonpath='{.status.succeeded}') != 1 ]]; then
      echo "Job $name failed:" >&2
      k logs -l "batch.kubernetes.io/job-name=$name" --all-containers --tail=20 --ignore-errors >&2 || true
      failed=yes
    fi
  done
  [[ -z $failed ]]
}
no_jobs() {
  # Their pods hold the volumes, and their network rules open the databases.
  part Job | k delete --ignore-not-found --cascade=foreground --wait -f - >/dev/null
  part NetworkPolicy | k delete --ignore-not-found -f - >/dev/null
}

# --- Databases, as the superuser that only a shell in the pod is
pg() {
  local primary
  primary=$(k get cluster.postgresql.cnpg.io "$1" -o jsonpath='{.status.currentPrimary}')
  [[ -n $primary ]] || { echo "$1 has no primary" >&2; return 1; }
  k exec -i "$primary" -c postgres -- psql -X -q -At -v ON_ERROR_STOP=1 "${@:2}"
}
# The names of a cluster's databases, each between spaces. One that is not among them is not there; no answer stops.
databases() {
  local names
  names=$(pg "$1" -c "SELECT datname FROM pg_database") || stop "Could not ask $1 for its databases; stopped"
  echo " ${names//$'\n'/ } "
}
# Gives the place of the database <in use> to <other>, and keeps it as <aside>.
swap_database() {
  local cluster=$1 used=$2 other=$3 aside=$4 there
  there=$(databases "$cluster")
  if [[ $there == *" $other "* ]]; then
    if [[ $there == *" $used "* ]]; then pg "$cluster" -c "ALTER DATABASE $used RENAME TO $aside"; fi
    pg "$cluster" -c "ALTER DATABASE $other RENAME TO $used"
    there=$(databases "$cluster")
  fi
  [[ $there == *" $used "* && $there == *" $aside "* && $there != *" $other "* ]] ||
    stop "$cluster does not have $used and $aside alone, but:$there"
}

# --- Volumes
volume_of() { k get pvc "$1" --ignore-not-found -o jsonpath='{.spec.volumeName}'; }
# A claim of this name, bound to this volume. A claim names its volume for good, so the one that is there goes; its volume
# is kept (`Retain`) with all it holds. The volume is reserved for the claim before that is made, so no other gets it
# (https://kubernetes.io/docs/concepts/storage/persistent-volumes/#reserving-a-persistentvolume).
swap_volume() {
  local claim=$1 volume=$2 now spec
  now=$(volume_of "$claim")
  if [[ $now != "$volume" ]]; then
    [[ -z $now ]] || k delete pvc "$claim" --wait >/dev/null
    spec=$(kubectl get pv "$volume" -o json)
    kubectl patch pv "$volume" --type=merge -p "$(jq -n --arg name "$claim" '{spec: {claimRef: {apiVersion: "v1",
      kind: "PersistentVolumeClaim", namespace: "unset", name: $name, uid: null, resourceVersion: null}}}')" >/dev/null
    new_claim "$claim" <<< "$spec"
  fi
  # A claim that names a volume may still wait for it.
  k wait --for=jsonpath='{.status.phase}'=Bound "pvc/$claim" --timeout=180s >/dev/null || stop "$claim is not bound to its volume. Run this again once it is"
  now=$(k get pvc "$claim" -o jsonpath='{.spec.volumeName} {.status.phase}')
  [[ $now == "$volume Bound" ]] || stop "$claim is not bound to $volume but: $now"
}
new_claim() {
  jq --arg claim "$1" '{apiVersion: "v1", kind: "PersistentVolumeClaim", metadata: {name: $claim}, spec: {volumeName: .metadata.name,
    accessModes: .spec.accessModes, storageClassName: .spec.storageClassName, resources: {requests: {storage: .spec.capacity.storage}}}}' |
    k create -f - >/dev/null
}

# --- The steps
locked=""
take_lock() {
  k create configmap deploy-lock --from-literal=deploying="restore" --from-literal=since="$(date -u +%FT%TZ)" >/dev/null ||
    stop "A deployment or a restore runs, or one was cut off: ./cluster.sh kubectl -n unset get configmap deploy-lock -o yaml. If none runs: ./cluster.sh kubectl -n unset delete configmap deploy-lock"
  locked=yes
}
trap 'if [[ -n $locked ]]; then k delete configmap deploy-lock >/dev/null; fi' EXIT

close_edge() {
  local rules
  rules=$(e get networkpolicy traefik -o json) || stop "Could not read the edge's network rules; stopped"
  jq -e '[.spec.ingress[]?.ports[]?.port] | index(8443) | not' <<< "$rules" >/dev/null ||
    stop "The deployed edge has no way in of its own to close. Deploy a commit that has one (edge/network.yaml, traefik-public) first"
  e delete networkpolicy traefik-public --ignore-not-found >/dev/null
  # Connections that are open already outlive a rule.
  e rollout restart daemonset/traefik >/dev/null
  e rollout status daemonset/traefik --timeout=600s >/dev/null
  echo "The edge is closed"
}
# deploy.sh makes them again. Each is gone, with its last request finished, before this goes on.
stop_writers() {
  k delete deployment api web indexer image-worker plugin-runner ozone plc group-host-console --ignore-not-found --cascade=foreground --wait >/dev/null
  k delete statefulset tap pds group-host rustfs --ignore-not-found --cascade=foreground --wait >/dev/null
  echo "Nothing writes any more"
}
# deploy.sh keeps them paused when it applies the manifests during a restore.
pause_backups() {
  local name
  for name in $backups; do k patch cronjob "backup-$name" --type=merge -p "{\"spec\":{\"suspend\":$1}}" >/dev/null; done
}
no_backups() {
  local running end=$((SECONDS + 4500))
  pause_backups true
  while :; do
    running=$(k get jobs -o json | jq -r '[.items[] | select((.spec.template.metadata.labels.app // "") | startswith("backup-"))
      | select((.status.active // 0) > 0) | .metadata.name] | join(" ")')
    [[ -n $running ]] || break
    ((SECONDS < end)) || stop "Still running: $running"
    echo "Waiting for $running"
    sleep "${POLL_S:-15}"
  done
  # The pods of finished ones hold the volumes.
  k get jobs -o json | jq --arg names "${backups// /|}" '{apiVersion: "v1", kind: "List", items: [.items[]
    | select((.spec.template.metadata.labels.app // "") | test("^backup-(" + $names + ")$"))]}' |
    k delete --ignore-not-found --cascade=foreground --wait -f - >/dev/null
}
last_list() {
  local id
  k create job last-list --from=cronjob/backup-deletions >/dev/null
  ended 1200 last-list && id=$(k logs job/last-list -c restic | sed -nE 's/^saved deletions ([0-9a-f]{64})$/\1/p') && [[ $id =~ ^[0-9a-f]{64}$ ]] ||
    stop "The last list of deleted accounts could not be saved, so members who left would come back. Nothing was switched. Only if the database is lost: ./restore.sh start-lost"
  # This one and no other, whatever the clocks say (backup/choose.sh).
  keep deletions "$id"
  echo "The last list of deleted accounts is saved"
  k delete job last-list --cascade=foreground --wait >/dev/null
}
choose() {
  local said key value
  part restore-choose | k create -f - >/dev/null
  ended 1000 restore-choose || stop "Nothing was chosen, and nothing changed"
  said=$(k logs job/restore-choose)
  grep -vE '^(set|deletions) ' <<< "$said" >&2 || true
  for key in set deletions; do
    value=$(sed -n "s/^$key //p" <<< "$said")
    [[ $value =~ ^([0-9a-f]{64}|none)$ ]] || stop "No $key in what was chosen"
    [[ $key == set || -z $(kept deletions) || $value == "$(kept deletions)" ]] || stop "That is not the last list of deleted accounts"
    keep "$key" "$value"
  done
  echo "Restores the set $(kept set)"
}
make_room() {
  local name=$1 claim
  pg postgres -c "CREATE DATABASE unset_$name OWNER migrator TEMPLATE template1" -c "REVOKE ALL ON DATABASE unset_$name FROM PUBLIC"
  pg plc-db -c "CREATE DATABASE plc_$name OWNER plc TEMPLATE template1"
  pg ozone-db -c "CREATE DATABASE ozone_$name OWNER ozone TEMPLATE template1"
  for claim in $claims; do
    # What a start that broke off left: a copy that nothing ever used.
    k delete pvc "$claim-restored" --ignore-not-found --wait >/dev/null
    k get pvc "$claim" -o json | jq '{apiVersion, kind, metadata: {name: (.metadata.name + "-restored")},
      spec: {accessModes: .spec.accessModes, storageClassName: .spec.storageClassName, resources: .spec.resources}}' | k create -f - >/dev/null
  done
}
switch() {
  local name=$1 claim volume other schema found had=""
  for claim in $claims; do
    if [[ -z $(kept "new-$claim") ]]; then
      other=$(volume_of "$claim-restored")
      volume=$(volume_of "$claim")
      [[ -n $other && -n $volume ]] || stop "$claim or its copy has no volume"
      kubectl patch pv "$volume" "$other" --type=merge -p '{"spec":{"persistentVolumeReclaimPolicy":"Retain"}}' >/dev/null
      keep "was-$claim" "$volume"
      keep "new-$claim" "$other"
    fi
    k delete pvc "$claim-restored" --ignore-not-found --wait >/dev/null
    swap_volume "$claim" "$(kept "new-$claim")"
  done
  swap_database plc-db plc "plc_$name" "plc_before_$name"
  swap_database ozone-db ozone "ozone_$name" "ozone_before_$name"
  # What deploy.sh refuses an earlier commit by: what the restored database really has had.
  for schema in $schemas; do
    found=$(pg postgres -d "unset_$name" -c "SELECT count(*) FROM drizzle.__drizzle_migrations WHERE name LIKE '${schema}\\_%'") ||
      stop "Could not ask what the restored database can run with; run the same start again"
    [[ $found == 0 ]] || had=$schema
  done
  use_database "unset_$name" "$(jq -n --arg key "SCHEMA.unset_$name" --arg had "$had" '{($key): (if $had == "" then null else $had end)}')"
}
# The PDS that belongs to it may have other lexicons than the last deployment published, so the next one does it again.
use_database() {
  local more=${2:-}
  [[ -n $more ]] || more='{}'
  k patch configmap ids --type=merge -p "$(jq -n --arg value "$1" --argjson more "$more" '{data: ({PG_DATABASE: $value, LEXICONS: null} + $more)}')" >/dev/null
}
# What stands beside the stores and still speaks of the other moment. Tap reads every repo again from an empty volume.
forget_derived() {
  k delete pvc data-tap-0 --ignore-not-found --wait >/dev/null
  k delete pod -l app=valkey --wait >/dev/null
}

start() {
  local lost=$1 name=${2:-} day=${3:-} ids database levels_from
  [[ $name =~ ^[a-z0-9]{1,12}$ ]] || stop "Give the restore a short name of small letters and digits, such as r1"
  [[ -z $day || $day =~ ^20[0-9]{2}-[0-9]{2}-[0-9]{2}$ ]] || stop "The day is written as 2026-12-24"
  [[ -f local/app.yaml && -f local/edge.yaml ]] || stop "No local/app.yaml: deploy.sh writes it. On a new cluster deploy first"
  take_lock
  restore_may start
  if [[ $restore_step == switching ]]; then
    [[ $(kept name) == "$name" ]] || stop "The restore $(kept name) is at \"switching\": start it again under that name, or go ./restore.sh back"
  else
    [[ $restore_step == none || $(kept name) != "$name" ]] || stop "$name broke off before it switched. Choose another name; nothing uses what it left"
    ids=$(k get configmap ids -o json) || stop "Could not read ids; stopped"
    database=$(jq -r '.data.PG_DATABASE // "unset"' <<< "$ids")
    levels_from=$database
    if [[ -n $lost ]]; then levels_from=none; fi
    print_jobs
    k delete configmap restore --ignore-not-found >/dev/null
    k create configmap restore --from-literal=step=loading --from-literal=name="$name" --from-literal=day="$day" \
      --from-literal=unset="unset_$name" --from-literal=plc="plc_$name" --from-literal=ozone="ozone_$name" \
      --from-literal=was-database="$database" --from-literal=levels-from="$levels_from" >/dev/null
    read_state
    close_edge
    no_jobs
    k delete job last-list --ignore-not-found --cascade=foreground --wait >/dev/null
    stop_writers
    no_backups
    if [[ -z $lost ]]; then last_list
    else echo "WITHOUT what the lost database knew: who left or closed their page since. Tell all members" >&2; fi
    part NetworkPolicy | k create -f - >/dev/null
    choose
    make_room "$name"
    # shellcheck disable=SC2086
    for job in $jobs; do part "$job" | k create -f - >/dev/null; done
    # shellcheck disable=SC2086
    ended 7500 $jobs || stop "Not restored, and nothing was switched. Start again with another name, or go ./restore.sh back"
    # shellcheck disable=SC2086
    for job in $jobs; do k logs "job/$job" --all-containers --tail=-1 | grep -E '(match its dump|matches its dump|are due|ended|stay closed|until|WITHOUT|snapshot [0-9a-f]+$)' || true; done
    no_jobs
    keep step switching
  fi
  echo "Switches to what was restored"
  switch "$name"
  forget_derived
  keep step switched
  echo "Restored, and closed to everyone. Now: ./deploy.sh <commit>, then ./restore.sh open"
}

back() {
  local name claim each there
  take_lock
  restore_may back
  name=$(kept name)
  close_edge
  stop_writers
  # A start that broke off early had not paused them yet.
  no_backups
  if [[ -f local/restore.yaml ]]; then no_jobs; fi
  if [[ $restore_step != loading ]]; then
    keep step going-back
    for claim in $claims; do
      [[ -n $(kept "was-$claim") ]] || continue
      k delete pvc "$claim-restored" --ignore-not-found --wait >/dev/null
      swap_volume "$claim" "$(kept "was-$claim")"
    done
    for each in plc ozone; do
      there=$(databases "$each-db")
      if [[ $there == *" ${each}_before_$name "* ]]; then swap_database "$each-db" "$each" "${each}_before_$name" "${each}_$name"
      else [[ $there == *" $each "* ]] || stop "$each-db has no database $each, but:$there"; fi
    done
    use_database "$(kept was-database)"
    forget_derived
  fi
  keep step back
  echo "Everything is as it was before. Now: ./deploy.sh <commit>, then ./restore.sh open"
}

# One question to the database in use, whose answer must be 0.
none() {
  local answer
  answer=$(pg postgres -d "$1" -c "$3") || stop "Could not ask the database; the edge stays closed"
  [[ $answer == 0 ]] || stop "$2: $answer. The edge stays closed"
}
open() {
  local each
  take_lock
  restore_may open
  if [[ $restore_step != opening ]]; then
    may_open
    keep from "$restore_step"
    # Before anybody gets in: what members do from then on is only in what was restored.
    keep step opening
  fi
  pause_backups false
  kubectl apply --server-side --field-manager=deploy.sh -l unset.sh/phase=open -f local/edge.yaml >/dev/null
  # Kept until here, so that a run that breaks off is run again.
  k delete configmap restore >/dev/null
  echo "Open. What it replaced is still there, with members who have left since. Delete it when you are sure:"
  if [[ $(kept from) == switched ]]; then
    echo "  databases: $(kept was-database) on postgres, plc_before_$(kept name) on plc-db, ozone_before_$(kept name) on ozone-db"
    for each in $claims; do echo "  volume: $(kept "was-$each") (was $each)"; done
  else
    echo "  databases: those that end in _$(kept name)"
    for each in $claims; do echo "  volume: $(kept "new-$each")"; done
  fi
}
# Everything that must hold before the edge opens.
may_open() {
  local database each
  for each in deployment/api deployment/web deployment/indexer deployment/plc deployment/ozone statefulset/pds statefulset/tap \
    statefulset/group-host statefulset/rustfs; do
    k rollout status "$each" --timeout="${OPEN_WAIT_S:-120}s" >/dev/null || stop "$each does not run: ./deploy.sh <commit> first. The edge stays closed"
  done
  if [[ $restore_step == switched ]]; then
    database=$(kept unset)
    [[ $(k get configmap ids -o jsonpath='{.data.PG_DATABASE}') == "$database" ]] || stop "ids names another database; the edge stays closed"
    none "$database" "Deleted accounts that the API has still to delete again" "SELECT count(*) FROM app.erasure_pending WHERE kind = 'deletion'"
    none "$database" "Sessions from before the restore" "SELECT count(*) FROM auth.session WHERE \"createdAt\" <= coalesce((SELECT max(at) FROM app.plugin_restore), 'infinity')"
    # What came back sealed was sealed with the keys of its day.
    if ! k exec deployment/api -c api -- bun --no-env-file src/libs/postgres/seal-check-cli.ts >&2; then
      [[ ${RESTORE_WITHOUT_KEYS:-} == yes ]] ||
        stop "The API's keys do not open everything that came back: put the keys of that day into seal_keyring beside today's, and deploy. RESTORE_WITHOUT_KEYS=yes opens all the same. The edge stays closed"
      echo "WITHOUT the keys to everything that came back, as RESTORE_WITHOUT_KEYS says" >&2
    fi
  fi
  k delete job restore-look --ignore-not-found --cascade=foreground --wait >/dev/null
  k create job restore-look --from=cronjob/attention >/dev/null
  ended 600 restore-look || stop "Something needs somebody first. The edge stays closed"
  k delete job restore-look --cascade=foreground --wait >/dev/null
}

case ${1:-} in
  start) start "" "${@:2}" ;;
  start-lost) start lost "${@:2}" ;;
  back) back ;;
  open) open ;;
  *) stop "restore.sh knows start <name> [day], start-lost <name> [day], open and back" ;;
esac
