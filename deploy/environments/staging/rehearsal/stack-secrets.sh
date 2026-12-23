#!/usr/bin/env bash
# Throwaway secret files for stack.sh: stack-secrets.sh <folder>. The folder holds the chat browser stack's already,
# which have the same names and formats; this adds what only staging has. Prints no value.
set -euo pipefail
cd "$1"
random() { openssl rand -hex 32 > "$1"; }
sha() { tr -d '\n' < "$1" | sha256sum | cut -d ' ' -f 1; }
# cert <name> <extendedKeyUsage> [subjectAltName]
cert() {
  [[ -e $1.key ]] || openssl ecparam -name prime256v1 -genkey -noout -out "$1.key"
  openssl req -new -key "$1.key" -subj "/CN=$1" |
    openssl x509 -req -sha256 -CA internal-ca.crt -CAkey internal-ca.key -set_serial "0x$(openssl rand -hex 16)" -days 30 \
      -extfile <(printf 'extendedKeyUsage=%s\n%s' "$2" "${3:+subjectAltName=$3}") -out "$1.crt"
}

# Staging has an authority for each purpose; here one signs everything.
for name in client-ca server-ca image-worker-ca openfga-ca; do cp internal-ca.crt "$name.crt"; done
cert openfga serverAuth DNS:openfga
cert plugin-worker clientAuth
bun -e 'const { privateKey, publicKey } = require("node:crypto").generateKeyPairSync("ed25519");
await Bun.write("plugin-worker-signing-key", privateKey.export({ type: "pkcs8", format: "pem" }));
await Bun.write("plugin-worker-public-key", publicKey.export({ format: "jwk" }).x);'
for name in valkey-queue-api-password valkey-queue-worker-password space-notify-key tap-admin-password; do random "$name"; done
# A first byte of 7f keeps it below the curve's order.
printf '7f%s' "$(openssl rand -hex 31)" > service-signing-key
for name in plugin-packages-reader plugin-packages-publisher plugin-data-api; do
  printf 'key%s' "$(openssl rand -hex 8)" > "$name-access-key"
  random "$name-secret-key"
done
cat > valkey-queue.conf <<CONF
maxmemory 192mb
user default off
user api on #$(sha valkey-queue-api-password) ~* &* +@all
user plugin-worker on #$(sha valkey-queue-worker-password) ~plugin-* +@all -@dangerous
CONF
chmod 0644 ./*
