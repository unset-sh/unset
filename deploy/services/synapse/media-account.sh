#!/bin/sh
# Makes Synapse's RustFS key: a service account of the root key whose inline policy is media-policy.json, reads, writes
# and lists of the synapse-media bucket only, through the admin API's add-service-accounts as
# .agents/tools/rustfs/provision.py does. Run once before Synapse starts (compose.yaml synapse-media-account); a key that
# exists already is kept. The root key reaches curl through a netrc file and the new key through stdin, never argv.
set -eu
read_key() { IFS= read -r value < "$1" || :; printf '%s' "$value" | tr -d '\r' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//'; }
root_access=$(read_key /run/secrets/rustfs_access_key)
root_secret=$(read_key /run/secrets/rustfs_secret_key)
access=$(read_key /run/secrets/synapse_media_access_key)
secret=$(read_key /run/secrets/synapse_media_secret_key)
netrc=$(mktemp)
chmod 600 "$netrc"
trap 'rm -f "$netrc"' EXIT
printf 'machine rustfs\nlogin %s\npassword %s\n' "$root_access" "$root_secret" > "$netrc"
admin() { curl -fsS --netrc-file "$netrc" --aws-sigv4 "aws:amz:us-east-1:s3" "$@"; }

if admin -o /dev/null "http://rustfs:9000/rustfs/admin/v3/info-service-account?accessKey=$access" 2>/dev/null; then
  echo "Synapse's media key exists"
  exit 0
fi
policy=$(tr -d '\n' < /etc/synapse/media-policy.json)
printf '{"accessKey":"%s","secretKey":"%s","name":"synapse-media","policy":%s}' "$access" "$secret" "$policy" |
  admin -o /dev/null -X PUT -H 'Content-Type: application/json' --data-binary @- \
    "http://rustfs:9000/rustfs/admin/v3/add-service-accounts"
echo "Made Synapse's media key"
