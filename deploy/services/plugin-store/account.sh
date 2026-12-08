#!/bin/sh
# Makes the plugins' RustFS keys, each a service account of the root key with an inline policy, as
# deploy/services/synapse/media-account.sh does: the API's `plugin-packages-reader` (reader-policy.json: gets on
# plugin-packages, nothing else), the publisher's `plugin-packages-publisher` (publisher-policy.json: puts and gets), and
# the API's `plugin-data-api` (../plugin-data/api-policy.json: gets, puts and deletes on plugin-data, nothing else). A key
# that exists keeps its secret and gets its policy file again. The root key reaches curl through a netrc file and the
# new keys through stdin, never argv.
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
account plugin-packages-reader /run/secrets/plugin_packages_reader_access_key \
  /run/secrets/plugin_packages_reader_secret_key /etc/plugin-store/reader-policy.json
account plugin-packages-publisher /run/secrets/plugin_packages_publisher_access_key \
  /run/secrets/plugin_packages_publisher_secret_key /etc/plugin-store/publisher-policy.json
account plugin-data-api /run/secrets/plugin_data_api_access_key \
  /run/secrets/plugin_data_api_secret_key /etc/plugin-data/api-policy.json
