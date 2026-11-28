#!/bin/sh
# One-time bootstrap against this stack's dedicated MinIO only; no key generation.
set -eu
export MC_CONFIG_DIR=/tmp/mc
root_user=$(cat /run/secrets/minio_root_user)
root_password=$(cat /run/secrets/minio_root_password)
app_key=$(cat /run/secrets/minio_app_access_key)
app_secret=$(cat /run/secrets/minio_app_secret_key)
: "${root_user:?}" "${root_password:?}" "${app_key:?}" "${app_secret:?}"
if [ "$root_user" = "$app_key" ]; then
  echo "MinIO application and root identities must be different." >&2
  exit 1
fi
fail() {
  # mc can echo an invalid credential in its error; never forward its output.
  echo "Langfuse storage initialization failed: $1." >&2
  exit 1
}
# mc reads missing credentials from non-interactive stdin. Keep passwords out
# of process arguments; printf is a shell builtin in the pinned image.
printf '%s\n%s\n' "$root_user" "$root_password" |
  mc alias set local http://langfuse-minio:9000 >/dev/null 2>&1 || fail "administrator connection"
mc mb --ignore-existing local/langfuse >/dev/null 2>&1 || fail "bucket creation"
mc anonymous set none local/langfuse >/dev/null 2>&1 || fail "private bucket policy"
if ! mc admin user info local "$app_key" >/dev/null 2>&1; then
  printf '%s\n%s\n' "$app_key" "$app_secret" |
    mc admin user add local >/dev/null 2>&1 || fail "application identity creation"
fi
mc admin policy create local langfuse-bucket /config/storage-policy.json >/dev/null 2>&1 || fail "application policy creation"
mc admin policy attach local langfuse-bucket --user "$app_key" >/dev/null 2>&1 || fail "application policy attachment"
# Do not reset credentials for an existing identity or retain administrative client state.
unset root_user root_password app_key app_secret
