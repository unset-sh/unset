#!/bin/sh
# Makes the picture proxy's RustFS key to the picture-cache bucket, `picture-cache-writer`, a service account of the
# root key with an inline policy (cache-writer-policy.json: gets and puts there, nothing else), as
# deploy/services/plugin-store/account.sh does. A key that exists keeps its secret and gets its policy file again. The
# root key reaches curl through a netrc file and the new key through stdin, never argv.
set -eu
read_key() { IFS= read -r value < "$1" || :; printf '%s' "$value" | tr -d '\r' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//'; }
netrc=$(mktemp)
chmod 600 "$netrc"
trap 'rm -f "$netrc"' EXIT
printf 'machine rustfs\nlogin %s\npassword %s\n' "$(read_key /run/secrets/rustfs_access_key)" \
  "$(read_key /run/secrets/rustfs_secret_key)" > "$netrc"
admin() { curl -fsS --netrc-file "$netrc" --aws-sigv4 "aws:amz:us-east-1:s3" "$@"; }

access=$(read_key /run/secrets/picture_cache_writer_access_key)
policy=$(tr -d '\n' < /etc/picture-proxy/cache-writer-policy.json)
if admin -o /dev/null "http://rustfs:9000/rustfs/admin/v3/info-service-account?accessKey=$access" 2>/dev/null; then
  printf '{"newPolicy":%s}' "$policy" |
    admin -o /dev/null -X POST -H 'Content-Type: application/json' --data-binary @- \
      "http://rustfs:9000/rustfs/admin/v3/update-service-account?accessKey=$access"
  echo "Kept picture-cache-writer and applied its policy again"
  exit 0
fi
printf '{"accessKey":"%s","secretKey":"%s","name":"picture-cache-writer","policy":%s}' "$access" \
  "$(read_key /run/secrets/picture_cache_writer_secret_key)" "$policy" |
  admin -o /dev/null -X PUT -H 'Content-Type: application/json' --data-binary @- \
    "http://rustfs:9000/rustfs/admin/v3/add-service-accounts"
echo "Made picture-cache-writer"
