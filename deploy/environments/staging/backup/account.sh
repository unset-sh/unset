#!/bin/sh
# Makes the backup store's key for backup.sh, `backup-writer`, a service account of the store's root key with an
# inline policy (writer-policy.json: list, get, put and delete in unset-backups, nothing else), as
# deploy/services/picture-proxy/cache-account.sh does. A key that exists keeps its secret and gets its policy again.
# The root key reaches curl through a netrc file and the new key through stdin, never argv.
set -eu
read_key() { IFS= read -r value < "$1" || :; printf '%s' "$value" | tr -d '\r' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//'; }
netrc=$(mktemp)
chmod 600 "$netrc"
trap 'rm -f "$netrc"' EXIT
printf 'machine rustfs-backup\nlogin %s\npassword %s\n' "$(read_key /run/secrets/rustfs_backup_access_key)" \
  "$(read_key /run/secrets/rustfs_backup_secret_key)" > "$netrc"
admin() { curl -fsS --netrc-file "$netrc" --aws-sigv4 "aws:amz:us-east-1:s3" "$@"; }

access=$(read_key /run/secrets/backup_writer_access_key)
policy=$(tr -d '\n' < /etc/unset-backup/writer-policy.json)
if admin -o /dev/null "http://rustfs-backup:9000/rustfs/admin/v3/info-service-account?accessKey=$access" 2>/dev/null; then
  printf '{"newPolicy":%s}' "$policy" |
    admin -o /dev/null -X POST -H 'Content-Type: application/json' --data-binary @- \
      "http://rustfs-backup:9000/rustfs/admin/v3/update-service-account?accessKey=$access"
  echo "Kept backup-writer and applied its policy again"
  exit 0
fi
printf '{"accessKey":"%s","secretKey":"%s","name":"backup-writer","policy":%s}' "$access" \
  "$(read_key /run/secrets/backup_writer_secret_key)" "$policy" |
  admin -o /dev/null -X PUT -H 'Content-Type: application/json' --data-binary @- \
    "http://rustfs-backup:9000/rustfs/admin/v3/add-service-accounts"
echo "Made backup-writer"
