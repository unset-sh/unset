#!/usr/bin/env bash
# Passes only for an image that unset-sh/tooling's image-staging workflow built on GitHub from this repository's
# staging branch, at the given commit, and prints its reference and that commit. Anything else exits 1.
# Usage: staging-verify-image.sh <name> <sha256:digest> <source commit, or "unrecorded" to accept any commit>
# Needs GH_TOKEN (attestations: read), REPO and a registry login. https://cli.github.com/manual/gh_attestation_verify
set -euo pipefail
name="${1:-}" digest="${2:-}" source="${3:-}"
image="ghcr.io/unset-sh/staging/$name@$digest"
die() {
  echo "::error::$image $1" >&2
  exit 1
}
[[ "$name" =~ ^[a-z0-9]+(-[a-z0-9]+)*$ ]] || die "has no valid image name."
[[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || die "is not named by sha256:<64 hex>."
from=()
if [ "$source" != unrecorded ]; then
  [[ "$source" =~ ^[0-9a-f]{40}$ ]] || die "needs the full source commit, not '$source'."
  from=(--source-digest "$source")
fi

# The signer digest is the tooling commit the image-staging-*.yml callers pin.
built="$(gh attestation verify "oci://$image" \
  --repo "$REPO" \
  --signer-workflow unset-sh/tooling/.github/workflows/image-staging.yml \
  --signer-digest b779ee50512ff9d93559a664b9d755116171d85c \
  --source-ref refs/heads/staging \
  ${from[@]+"${from[@]}"} \
  --deny-self-hosted-runners \
  --format json --jq '[.[].verificationResult.signature.certificate.sourceRepositoryDigest] | unique | join(" ")')" ||
  die "is not an image-staging build of staging at commit $source. Nothing is run from it."
echo "$image $built"
