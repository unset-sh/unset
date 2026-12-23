#!/usr/bin/env bash
# This cluster's secrets, all synthetic, straight into Kubernetes. Every value lives once, in the Secret `material` of
# namespace unset-keys, which no workload runs in or may read; each workload's own Secret holds only the files it
# mounts, copied from there. Safe to run again: it makes what is missing, never replaces a value and prints none. Values
# pass through a private temporary folder on this machine, removed at the end.
# To replace a certificate: delete its two files from `material` and run this again.
set -euo pipefail
. "$(dirname "$0")/cluster.sh"
here=$(cd "$(dirname "$0")" && pwd)
umask 077
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
mkdir "$dir/values"
cd "$dir/values"

kubectl create namespace unset-keys --dry-run=client -o yaml | kubectl apply -f - >/dev/null
if kubectl -n unset-keys get secret material >/dev/null 2>&1; then
  kubectl -n unset-keys get secret material -o json |
    jq -r '.data // {} | to_entries[] | "\(.key) \(.value)"' |
    while read -r name value; do printf '%s' "$value" | base64 -d > "$name"; done
else
  kubectl -n unset-keys create secret generic material >/dev/null
fi

create() {
  local name=$1
  shift
  if [[ -s $name ]]; then return 0; fi
  "$@" > "$name.new"
  mv "$name.new" "$name"
  echo "Made $name"
}
# No newline: CloudNativePG would make it part of the password.
random() { printf %s "$(openssl rand -hex 32)"; }
p256() { openssl ecparam -name prime256v1 -genkey -noout; }
k256() { openssl ecparam -name secp256k1 -genkey -noout -outform DER | tail -c +8 | head -c 32 | od -An -tx1 | tr -d " \n"; }
ca() {
  openssl req -x509 -new -sha256 -key "$1.key" -days 1825 -subj "/CN=unset k3s-staging $1" \
    -addext "basicConstraints=critical,CA:TRUE,pathlen:0" -addext "keyUsage=critical,keyCertSign,cRLSign"
}
# cert <name> <ca> <extendedKeyUsage> [subjectAltName]
cert() {
  printf 'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=%s\n%s\n' \
    "$3" "${4:+subjectAltName=$4}" > ext
  openssl req -new -key "$1.key" -subj "/CN=$1" |
    openssl x509 -req -sha256 -CA "$2.crt" -CAkey "$2.key" -set_serial "0x$(openssl rand -hex 16)" -days 397 -extfile ext 2>/dev/null
}
pair() {
  create "$1.key" p256
  create "$1.crt" cert "$@"
}
oauth_keyset() {
  bun -e 'const k = require("node:crypto").generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });
process.stdout.write(JSON.stringify({ keys: [{ ...k, kid: "k3s-staging-1", alg: "ES256" }] }))'
}
keyring() { printf '{"active":"k1","keys":{"k1":"%s"}}' "$(openssl rand -base64 32)"; }
sha() { shasum -a 256 "$1" | cut -d ' ' -f 1; }
access_key() { printf 'k3s%s' "$(openssl rand -hex 8)"; }

# Four authorities, so a certificate means one thing: `client-ca` signs the API's callers, `server-ca` only the API,
# `data-ca` the stores and the image worker, `edge-ca` the names a browser or a pod opens at the edge, and the mail
# catcher, because it is the one that the API and the PDS trust beside the public ones.
for name in client-ca server-ca data-ca edge-ca; do
  create "$name.key" p256
  create "$name.crt" ca "$name"
done
service() { printf 'DNS:%s,DNS:%s.unset,DNS:%s.unset.svc' "$1" "$1" "$1"; }
# The API shows this certificate to the image worker too, so it is also a client's.
pair api server-ca serverAuth,clientAuth "$(service api)"
pair web client-ca clientAuth
for name in image-worker valkey valkey-queue; do pair "$name" data-ca serverAuth "$(service "$name")"; done
pair postgres data-ca serverAuth "$(service postgres-rw),$(service postgres-ro),$(service postgres-r)"
pair plc-db data-ca serverAuth "$(service plc-db-rw),$(service plc-db-ro),$(service plc-db-r)"
pair ozone-db data-ca serverAuth "$(service ozone-db-rw),$(service ozone-db-ro),$(service ozone-db-r)"
pair mailpit edge-ca serverAuth "$(service mailpit)"
pair edge edge-ca serverAuth "DNS:k3s.unset.sh,DNS:k3s.unset.ac,DNS:plc.k3s.unset.ac,DNS:ozone.k3s.unset.ac,DNS:groups.k3s.unset.ac,DNS:*.k3s.unset.name,DNS:*.c.k3s.unset.name"

for role in migrator backend backend_auth door indexer deletion_reader plc ozone; do create "pg_${role}_password" random; done
# Empty: nobody logs in as `plugin_operator` until somebody puts a password in `material` (README.md).
[[ -e pg_plugin_operator_password ]] || : > pg_plugin_operator_password
for name in better_auth_secret space_notify_key rate_limit_key tap_admin_password pds_jwt_secret \
  pds_admin_password ozone_admin_password valkey_password valkey_queue_api_password valkey_queue_web_password; do
  create "$name" random
done
for name in pds_plc_rotation_key ozone_signing_key service_signing_key; do create "$name" k256; done
# Without it no backup can be read. Keep it outside the cluster too (README, Restore from the backup).
create backup_password random
create seal_keyring keyring
mail_url() { printf 'smtp://api:%s@mailpit:1025' "$(random)"; }
create mail_smtp_url mail_url
create atproto_oauth_keyset oauth_keyset
for name in rustfs plugin_packages_reader plugin_packages_publisher plugin_data_api rustfs_backup backup_writer; do
  create "${name}_access_key" access_key
  create "${name}_secret_key" random
done

valkey_tls() {
  printf '%s\n' "bind * -::*" "port 0" "tls-port 6379" "tls-cert-file /run/secrets/tls.crt" "tls-key-file /run/secrets/tls.key" \
    "tls-ca-cert-file /run/secrets/data-ca.crt" "tls-auth-clients no" "maxmemory 192mb"
}
valkey_config() {
  valkey_tls
  echo "requirepass $(cat valkey_password)"
}
# One user for each client, holding only its own keys and, for web, only the commands of its limits
# (../staging/README.md).
valkey_queue_config() {
  valkey_tls
  echo "user default off"
  echo "user api on #$(sha valkey_queue_api_password) ~* &* +@all"
  echo "user web on #$(sha valkey_queue_web_password) ~rl:* resetchannels -@all +hello +eval +time +hmget +hset +pexpire"
}
create valkey.conf valkey_config
create valkey-queue.conf valkey_queue_config
rm -f ext

# Only new names are added to `material`.
kubectl create secret generic material -n unset-keys --from-file=. --dry-run=client -o json > ../material.json
kubectl -n unset-keys get secret material -o json | jq '.data // {}' > ../have.json
jq --slurpfile have ../have.json '{data: (.data | with_entries(select(.key as $k | $have[0] | has($k) | not)))}' ../material.json > ../add.json
kubectl -n unset-keys patch secret material --patch-file ../add.json >/dev/null

# give <namespace> <secret> <file or name-in-secret=file>...
give() {
  local namespace=$1 name=$2 type=generic arg
  shift 2
  local args=()
  for arg in "$@"; do
    if [[ $arg == type=* ]]; then args+=("--type=${arg#type=}"); else args+=("--from-file=$arg"); fi
  done
  kubectl create secret "$type" "$name" -n "$namespace" "${args[@]}" --dry-run=client -o json |
    kubectl apply --server-side --field-manager=secrets.sh -f - >/dev/null
}
basic() {
  printf %s "$2" > username
  give unset "pg-$2" type=kubernetes.io/basic-auth username "password=$1"
  rm username
  # CloudNativePG watches a Secret with this label, so a new value reaches the role.
  kubectl -n unset label --overwrite secret "pg-$2" cnpg.io/reload=true >/dev/null
}
for namespace in unset unset-edge; do kubectl get namespace "$namespace" >/dev/null; done
basic pg_migrator_password migrator
basic pg_plc_password plc
basic pg_ozone_password ozone
give unset postgres-server-ca ca.crt=data-ca.crt
for db in postgres plc-db ozone-db; do give unset "$db-server-tls" type=kubernetes.io/tls "tls.crt=$db.crt" "tls.key=$db.key"; done
kubectl -n unset label --overwrite secret postgres-server-ca postgres-server-tls plc-db-server-tls ozone-db-server-tls cnpg.io/reload=true >/dev/null
give unset migrate data-ca.crt pg_migrator_password pg_backend_password pg_backend_auth_password pg_door_password pg_indexer_password \
  pg_plugin_operator_password pg_deletion_reader_password
give unset valkey valkey.conf data-ca.crt tls.crt=valkey.crt tls.key=valkey.key
give unset valkey-queue valkey.conf=valkey-queue.conf data-ca.crt tls.crt=valkey-queue.crt tls.key=valkey-queue.key
give unset rustfs rustfs_access_key rustfs_secret_key
give unset plugin-store-account rustfs_access_key rustfs_secret_key plugin_packages_reader_access_key \
  plugin_packages_reader_secret_key plugin_packages_publisher_access_key plugin_packages_publisher_secret_key \
  plugin_data_api_access_key plugin_data_api_secret_key
give unset rustfs-backup rustfs_backup_access_key rustfs_backup_secret_key
give unset backup-store-account rustfs_backup_access_key rustfs_backup_secret_key backup_writer_access_key backup_writer_secret_key
give unset backup backup_writer_access_key backup_writer_secret_key backup_password
give unset backup-databases data-ca.crt pg_migrator_password pg_plc_password pg_ozone_password
give unset backup-deletions data-ca.crt pg_deletion_reader_password
give unset plugin-hello plugin_packages_publisher_access_key plugin_packages_publisher_secret_key
# While OpenFGA is still here, so may be API copies that read these two as they start.
earlier=""
if [[ -n $(kubectl -n unset get deployment/openfga --ignore-not-found -o name) ]]; then earlier="openfga_key outbound-cas.crt"; fi
# shellcheck disable=SC2086
give unset api $earlier data-ca.crt client-ca.crt edge-ca.crt api.crt api.key pg_backend_password pg_backend_auth_password \
  better_auth_secret seal_keyring atproto_oauth_keyset space_notify_key service_signing_key valkey_password \
  valkey_queue_api_password plugin_packages_reader_access_key plugin_packages_reader_secret_key \
  plugin_data_api_access_key plugin_data_api_secret_key mail_smtp_url
give unset mailpit tls.crt=mailpit.crt tls.key=mailpit.key
give unset web web.crt web.key server-ca.crt data-ca.crt valkey_queue_web_password rate_limit_key
give unset image-worker image-worker.crt image-worker.key server-ca.crt
give unset indexer data-ca.crt pg_indexer_password tap_admin_password
give unset tap tap_admin_password edge-ca.crt
give unset pds pds_jwt_secret pds_admin_password pds_plc_rotation_key edge-ca.crt
give unset pds-setup pds_admin_password
give unset ozone data-ca.crt edge-ca.crt ozone_signing_key ozone_admin_password ozone_db_password=pg_ozone_password
give unset plc data-ca.crt plc_db_password=pg_plc_password
give unset-edge edge-tls edge.crt edge.key
# Mail to the outside is on while an operator's Secret `mail` is there (README, Send mail to the outside).
outside=$(kubectl -n unset-keys get secret mail --ignore-not-found -o json)
if [[ -n $outside ]]; then
  mkdir ../mail
  for name in url from recipients; do jq -r --arg name "$name" '.data[$name] // "" | @base64d' <<< "$outside" > "../mail/$name"; done
  bun --no-env-file "$here/mail-relay.ts" ../mail
  give unset mail-relay relay.json=../mail/relay.json matching=../mail/matching
else
  kubectl -n unset delete secret mail-relay --ignore-not-found >/dev/null
fi
kubectl create configmap public-keys -n unset --from-file=edge-ca.crt --dry-run=client -o yaml | kubectl apply -f - >/dev/null
echo "Secrets are in place"
