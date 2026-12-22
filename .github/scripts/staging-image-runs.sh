#!/usr/bin/env bash
# Sourced by the scripts that look up what the image-staging-*.yml runs pushed. Needs REPO and GH_TOKEN (actions: read).

# The id of a successful push run of a workflow on staging at a commit, or nothing. The conclusion is read from each
# run: the API's status=success filter can leave out a run that has finished successfully.
run_at() {
  gh api "repos/$REPO/actions/workflows/$1/runs?branch=staging&event=push&head_sha=$2&per_page=20" \
    --jq '[.workflow_runs[] | select(.conclusion == "success")][0].id // empty'
}

# The pushed digest, which each image workflow's "pushed" job carries in its name. Every attempt of the run is read: a
# run started again builds again, and when that gave another digest nothing says which of the two was tested.
digest_of() {
  local digests
  digests="$(gh api "repos/$REPO/actions/runs/$1/jobs?filter=all&per_page=100" --jq '.jobs[].name' |
    sed -nE 's/^pushed (sha256:[0-9a-f]{64})$/\1/p' | sort -u)"
  if [ "$(grep -c . <<<"$digests")" -gt 1 ]; then
    echo "::error::Run $1 built its image more than once and pushed different digests: ${digests//$'\n'/ }" >&2
    return 1
  fi
  echo "$digests"
}
