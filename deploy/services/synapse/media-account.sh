#!/bin/sh
# Makes the two RustFS keys to the synapse-media bucket, each a service account of the root key with an inline policy,
# through the admin API's add-service-accounts as .agents/tools/rustfs/provision.py does: Synapse's own
# (media-policy.json: reads, writes and lists, no delete) and the API's `synapse-media-deleter`
# (media-deleter-policy.json: deletes under local_content/ and nothing else). Run before Synapse starts (compose.yaml
# synapse-media-account). A key that exists keeps its secret and gets its policy file again (update-service-account,
# answered 204 by RustFS 1.0.7), so a tightened policy reaches an existing deployment. The root key reaches curl
# through a netrc file and the new keys through stdin, never argv.
set -eu
read_key() { IFS= read -r value < "$1" || :; printf '%s' "$value" | tr -d '\r' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//'; }
netrc=$(mktemp)
chmod 600 "$netrc"
trap 'rm -f "$netrc"' EXIT
printf 'machine rustfs\nlogin %s\npassword %s\n' "$(read_key /run/secrets/rustfs_access_key)" \
  "$(read_key /run/secrets/rustfs_secret_key)" > "$netrc"
admin() { curl -fsS --netrc-file "$netrc" --aws-sigv4 "aws:amz:us-east-1:s3" "$@"; }

# account <name> <access key file> <secret key file> <policy file>
account() {
  access=$(read_key "$2")
  policy=$(tr -d '\n' < "$4")
  if admin -o /dev/null "http://rustfs:9000/rustfs/admin/v3/info-service-account?accessKey=$access" 2>/dev/null; then
    printf '{"newPolicy":%s}' "$policy" |
      admin -o /dev/null -X POST -H 'Content-Type: application/json' --data-binary @- \
        "http://rustfs:9000/rustfs/admin/v3/update-service-account?accessKey=$access"
    echo "Kept $1 and applied its policy again"
    return
  fi
  printf '{"accessKey":"%s","secretKey":"%s","name":"%s","policy":%s}' "$access" "$(read_key "$3")" "$1" "$policy" |
    admin -o /dev/null -X PUT -H 'Content-Type: application/json' --data-binary @- \
      "http://rustfs:9000/rustfs/admin/v3/add-service-accounts"
  echo "Made $1"
}
account synapse-media /run/secrets/synapse_media_access_key /run/secrets/synapse_media_secret_key \
  /etc/synapse/media-policy.json
account synapse-media-deleter /run/secrets/synapse_media_deleter_access_key \
  /run/secrets/synapse_media_deleter_secret_key /etc/synapse/media-deleter-policy.json
