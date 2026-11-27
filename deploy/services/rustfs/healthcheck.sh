#!/bin/sh
# The bucket is ready when a signed GetBucketLocation succeeds. An unsigned
# request is 403 both when the bucket exists and when it does not (RustFS
# 1.0.7, observed), so /health alone cannot tell them apart. The image
# entrypoint answers /health/ready before it finishes creating the bucket.
# Credentials are read here and handed to curl through a short-lived netrc
# file, never as arguments of this script.
set -eu
curl -fsS http://127.0.0.1:9000/health >/dev/null
if [ -n "${RUSTFS_ACCESS_KEY_FILE:-}" ]; then
  IFS= read -r access < "$RUSTFS_ACCESS_KEY_FILE" || :
  IFS= read -r secret < "$RUSTFS_SECRET_KEY_FILE" || :
else
  access=$RUSTFS_ACCESS_KEY
  secret=$RUSTFS_SECRET_KEY
fi
access=$(printf '%s' "$access" | tr -d '\r' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')
secret=$(printf '%s' "$secret" | tr -d '\r' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')
bucket=${RUSTFS_BUCKET:?}
netrc=$(mktemp)
chmod 600 "$netrc"
trap 'rm -f "$netrc"' EXIT
printf 'machine 127.0.0.1\nlogin %s\npassword %s\n' "$access" "$secret" > "$netrc"
curl -fsS --netrc-file "$netrc" --aws-sigv4 "aws:amz:us-east-1:s3" \
  "http://127.0.0.1:9000/${bucket}?location" >/dev/null
