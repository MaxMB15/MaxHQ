#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Max Boksem

# Prints the newest commit under this one whose push run of a workflow passed,
# so a run can check what changed since. It fails when there's none, or when
# GitHub doesn't answer. It needs the whole history and GH_TOKEN.
#
#   bash scripts/last-passed.sh <workflow file> <branch>

set -euo pipefail

[[ $# -eq 2 ]] || { echo "usage: last-passed.sh <workflow file> <branch>" >&2; exit 2; }
passed=$(gh api --method GET "repos/$GITHUB_REPOSITORY/actions/workflows/$1/runs" \
	-f branch="$2" -f event=push -f status=success -f per_page=50 --jq '.workflow_runs[].head_sha')
for sha in $passed; do
	if git merge-base --is-ancestor "$sha" HEAD 2> /dev/null; then
		echo "$sha"
		exit 0
	fi
done
exit 1
