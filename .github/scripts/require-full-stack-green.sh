#!/usr/bin/env bash
# Exits 0 only when the newest full-stack.yml run on staging for exactly this commit has completed and succeeded.
# No run, a run still going, or a failed or cancelled newest run exits 1 with an ::error:: line. Reads only, through
# gh api with a read-only token. Usage: require-full-stack-green.sh <40-hex commit>
set -euo pipefail
sha="${1:-}"
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || { echo "::error::Give the full 40-character commit SHA, not '$sha'."; exit 1; }
repo="${GITHUB_REPOSITORY:-unset-sh/unset}"
runs="$(gh api "repos/$repo/actions/workflows/full-stack.yml/runs?branch=staging&head_sha=$sha&per_page=100")"
newest="$(jq -c --arg sha "$sha" '[.workflow_runs[] | select(.head_sha == $sha and .head_branch == "staging")]
  | sort_by(.created_at) | last // empty' <<<"$runs")"
if [ -z "$newest" ]; then
  echo "::error::No full-stack run on staging for $sha. Push it to staging or dispatch full-stack.yml there first."
  exit 1
fi
status="$(jq -r .status <<<"$newest")"
conclusion="$(jq -r '.conclusion // "none"' <<<"$newest")"
link="$(jq -r .html_url <<<"$newest")"
if [ "$status" != completed ]; then
  echo "::error::The newest full-stack run for $sha is still $status: $link"
  exit 1
fi
if [ "$conclusion" != success ]; then
  echo "::error::The newest full-stack run for $sha concluded $conclusion: $link"
  exit 1
fi
echo "full-stack passed for $sha: $link"
