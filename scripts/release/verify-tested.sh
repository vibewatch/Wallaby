#!/usr/bin/env bash
# Succeeds when COMMIT is code that passed the full CI: either it ran on COMMIT itself, or COMMIT
# merged a pull request into main whose head passed CI as a pull request into main, and COMMIT has
# exactly that head's files. A release, a deployment, and the signed apps rely on it.
#
#   GH_TOKEN=… GITHUB_REPOSITORY=owner/name scripts/release/verify-tested.sh COMMIT
set -Eeuo pipefail
commit=$(git rev-parse "${1:?commit}^{commit}")
repo=${GITHUB_REPOSITORY:?}

# How many successful full CI runs COMMIT has (run by hand, or for a pull request into main); with a
# pull request NUMBER, only those for that pull request. Runs for pushes to dev cover only what changed.
# A pull request's run is found by its name (run-name in ci.yml), "#NUMBER into BASE: title", because
# GitHub stops listing a pull request on its runs once it merges.
passed() { # commit [number]
  local filter='.event == "workflow_dispatch" or (.event == "pull_request" and (.display_title | test("^#[0-9]+ into main: ")))'
  [[ -n "${2:-}" ]] && filter=".event == \"pull_request\" and (.display_title | startswith(\"#$2 into main: \"))"
  gh api "repos/$repo/actions/workflows/ci.yml/runs?head_sha=$1&status=success&per_page=50" \
    --jq "[.workflow_runs[] | select($filter)] | length"
}

if [[ "$(passed "$commit")" -gt 0 ]]; then
  echo "The full CI passed on $commit."
  exit 0
fi

pr=$(gh api "repos/$repo/commits/$commit/pulls" --jq '[.[] | select(.base.ref == "main" and .merge_commit_sha == "'"$commit"'")][0] // empty')
if [[ -z "$pr" ]]; then
  echo "::error::The full CI has not passed on $commit, and it merged no pull request into main." >&2
  exit 1
fi
number=$(jq -r .number <<< "$pr")
head=$(jq -r .head.sha <<< "$pr")
git cat-file -e "$head^{commit}" 2>/dev/null || git fetch -q --no-tags origin "$head"
if [[ "$(git rev-parse "$commit^{tree}")" != "$(git rev-parse "$head^{tree}")" ]]; then
  echo "::error::$commit (pull request #$number) does not have the files of its head $head, so that head's CI says nothing about it; run CI on main." >&2
  exit 1
fi
if [[ "$(passed "$head" "$number")" -eq 0 ]]; then
  echo "::error::CI has not passed on $head as pull request #$number." >&2
  exit 1
fi
echo "$commit has the files of #$number's head $head, which passed CI."
