#!/usr/bin/env bash
# Runs every test in the named folders of deploy/test (`"edge image-worker"`) against the Docker images of this commit.
# Fails also when a file there did not run or a test was skipped, as either would look like a pass.
# Needs HEALTH_API_IMAGE, the API image to test, already on this machine.
set -euo pipefail
: "${HEALTH_API_IMAGE:?names the API image to test}"
read -ra folders <<<"${1:?names the folders of deploy/test to run}"
paths=("${folders[@]/#/./deploy/test/}")
export HEALTH_STACK=1
log="$(mktemp)"
trap 'rm -f "$log"' EXIT
bun test "${paths[@]}" --timeout 900000 2>&1 | tee "$log"

files=$(($(find "${paths[@]}" -name '*.test.ts' | wc -l)))
if ! grep -qE "^Ran [0-9]+ tests across $files files?\." "$log"; then
  echo "::error::Not every one of the $files test files in ${paths[*]} ran."
  exit 1
fi
if grep -qE '^ *[0-9]+ (skip|todo)$' "$log"; then
  echo "::error::A test in ${paths[*]} was skipped."
  exit 1
fi
