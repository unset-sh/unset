#!/bin/sh
# Download and verify public OS artifacts only. Does not create or start a VM.
set -eu
umask 077
[ "$#" -eq 1 ] || { echo "Usage: verify-os-image.sh /new/absolute/download-directory" >&2; exit 2; }
case "$1" in /*) ;; *) echo "Use a new absolute directory." >&2; exit 2 ;; esac
for tool in curl gpg sha256sum awk; do
  command -v "$tool" >/dev/null || { echo "Missing verification dependency: $tool" >&2; exit 1; }
done
mkdir -- "$1" # Refuse an existing download directory; never overwrite artifacts.
cd -- "$1"
mkdir -m 700 gnupg
export GNUPGHOME="$PWD/gnupg"
base=https://cloud-images.ubuntu.com/releases/noble/release-20261017
fingerprint=D2EB44626FDDC30B513D5BB71A5D6C4C7DB87C81
image=ubuntu-24.04-server-cloudimg-amd64.img
expected=04e8f2461a16a44e78a370284471f29616cdd9baf1893df25807b71f985b6c94
fetch() {
  curl --fail --show-error --location --proto '=https' --proto-redir '=https' --tlsv1.2 --retry 3 "$1" -o "$2"
}
fetch "$base/SHA256SUMS" SHA256SUMS
fetch "$base/SHA256SUMS.gpg" SHA256SUMS.gpg
fetch "https://keyserver.ubuntu.com/pks/lookup?op=get&search=0x$fingerprint" ubuntu-signing-key.asc
gpg --batch --import ubuntu-signing-key.asc
actual=$(gpg --batch --with-colons --fingerprint "$fingerprint" | awk -F: '$1 == "fpr" { print $10; exit }')
[ "$actual" = "$fingerprint" ] || { echo "Unexpected Ubuntu signing-key fingerprint." >&2; exit 1; }
gpg --batch --status-fd 1 --verify SHA256SUMS.gpg SHA256SUMS > signature-status.txt
awk -v expected="$fingerprint" '$2 == "VALIDSIG" && ($3 == expected || $NF == expected) { valid = 1 } END { exit !valid }' signature-status.txt || {
  echo "Checksum signature was not made by the reviewed Ubuntu key." >&2
  exit 1
}
listed=$(awk -v image="$image" '$2 == "*" image || $2 == image { print $1 }' SHA256SUMS)
[ "$listed" = "$expected" ] || { echo "Signed image checksum differs from the reviewed pin." >&2; exit 1; }
fetch "$base/$image" "$image"
printf '%s  %s\n' "$expected" "$image" | sha256sum --check --strict
printf '%s\n' 'Ubuntu signature, pinned checksum and downloaded image verified. No VM created.'
