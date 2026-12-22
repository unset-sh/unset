#!/usr/bin/env bash
# Sourced by the scripts that look up what the image-staging-*.yml runs pushed. Needs REPO and GH_TOKEN (actions: read).
# Each function fails when GitHub does not answer. Bash drops `set -e` inside $(...), so they say so themselves.

# The push runs of a workflow on staging at a commit, one "<id> <conclusion>" a line; "going" for one not finished. The
# conclusion is read from each run: the API's status=success filter can leave out a run that has finished successfully.
runs_at() {
  gh api --paginate "repos/$REPO/actions/workflows/$1/runs?branch=staging&event=push&head_sha=$2&per_page=100" \
    --jq '.workflow_runs[] | "\(.id) \(.conclusion // "going")"'
}

# The ids of those that succeeded.
passed_at() {
  runs_at "$1" "$2" | sed -n 's/ success$//p'
}

# The digests the given runs pushed, which each image workflow's "pushed" job carries in its name. Every attempt of a
# run is read, since a run started again builds again.
pushed_by() {
  local run
  for run in "$@"; do
    gh api --paginate "repos/$REPO/actions/runs/$run/jobs?filter=all&per_page=100" --jq '.jobs[].name' || return 1
  done | sed -nE 's/^pushed (sha256:[0-9a-f]{64})$/\1/p' | sort -u
}

# The one digest the successful runs of a commit pushed. When they pushed several, nothing says which was tested.
digest_of() {
  local digests
  digests="$(pushed_by "$@")" || return 1
  if [ "$(grep -c . <<<"$digests")" != 1 ]; then
    echo "::error::The runs $* pushed ${digests:+different digests: }${digests:-no digest}" | tr '\n' ' ' >&2
    echo >&2
    return 1
  fi
  echo "$digests"
}
