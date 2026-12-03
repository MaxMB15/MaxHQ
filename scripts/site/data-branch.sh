#!/bin/sh
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Max Boksem

# Reads and writes the site-data branch, which keeps what the website needs
# from one build to the next: the download-count history, the quality records
# and the latest HTML reports. The branch holds a single commit with no parent,
# replaced on every write, so the reports that change on each merge never pile
# up in the repository's history.
#
#   sh scripts/site/data-branch.sh fetch <dir>
#   sh scripts/site/data-branch.sh publish <dir> <message>
#
# fetch puts the branch's files in <dir>, a new folder. It stays empty when the
# branch doesn't exist yet. publish commits everything in <dir> as the branch's
# only commit and force-pushes it, unless nothing changed. The push only
# replaces the commit fetch found, so a write that raced past the workflows'
# site-data concurrency group fails instead of dropping the other one's data.
#
# GITHUB_TOKEN, when set, authenticates both. It reaches git through the
# environment, so it never lands in .git/config or on a command line. The
# repository is GITHUB_REPOSITORY on GITHUB_SERVER_URL, as Actions sets them.

set -eu

branch=site-data
server=${GITHUB_SERVER_URL:-https://github.com}
remote="$server/${GITHUB_REPOSITORY:?GITHUB_REPOSITORY names the repository, as owner/name}"

if [ -n "${GITHUB_TOKEN:-}" ]; then
	basic=$(printf 'x-access-token:%s' "$GITHUB_TOKEN" | base64 | tr -d '\n')
	# Actions hides the token in logs, but not this encoding of it.
	[ -n "${GITHUB_ACTIONS:-}" ] && echo "::add-mask::$basic"
	GIT_CONFIG_COUNT=1
	GIT_CONFIG_KEY_0="http.$server/.extraheader"
	GIT_CONFIG_VALUE_0="AUTHORIZATION: basic $basic"
	export GIT_CONFIG_COUNT GIT_CONFIG_KEY_0 GIT_CONFIG_VALUE_0
fi

fetch() {
	dir=$1
	mkdir -p "$dir"
	git -C "$dir" -c init.defaultBranch="$branch" init -q
	git -C "$dir" remote add origin "$remote"
	# ls-remote exits 2 when the branch isn't there. Anything else that isn't
	# 0 means GitHub couldn't be read, and starting over then would lose the
	# history.
	found=0
	git -C "$dir" ls-remote --exit-code --heads origin "$branch" > /dev/null || found=$?
	base=
	case $found in
	0)
		git -C "$dir" fetch -q --depth 1 origin "refs/heads/$branch"
		git -C "$dir" checkout -q --detach FETCH_HEAD
		base=$(git -C "$dir" rev-parse HEAD)
		echo "Fetched $branch at $base."
		;;
	2) echo "There's no $branch branch yet, so it starts empty." ;;
	*)
		echo "The $branch branch couldn't be read." >&2
		exit 1
		;;
	esac
	printf '%s\n' "$base" > "$dir/.git/site-data-base"
}

publish() {
	dir=$1
	message=$2
	base=$(cat "$dir/.git/site-data-base")
	git -C "$dir" add -A
	tree=$(git -C "$dir" write-tree)
	if [ -n "$base" ] && [ "$tree" = "$(git -C "$dir" rev-parse "$base^{tree}")" ]; then
		echo "Nothing changed, so $branch stays at $base."
		return 0
	fi
	commit=$(
		GIT_AUTHOR_NAME="github-actions[bot]" \
			GIT_AUTHOR_EMAIL="41898282+github-actions[bot]@users.noreply.github.com" \
			GIT_COMMITTER_NAME="github-actions[bot]" \
			GIT_COMMITTER_EMAIL="41898282+github-actions[bot]@users.noreply.github.com" \
			git -C "$dir" commit-tree "$tree" -m "$message"
	)
	# An empty lease means the branch mustn't exist yet.
	git -C "$dir" push -q --force-with-lease="refs/heads/$branch:$base" origin "$commit:refs/heads/$branch"
	echo "Pushed $branch at $commit."
}

case ${1:-} in
fetch)
	[ $# -eq 2 ] || {
		echo "Usage: $0 fetch <dir>" >&2
		exit 2
	}
	fetch "$2"
	;;
publish)
	[ $# -eq 3 ] || {
		echo "Usage: $0 publish <dir> <message>" >&2
		exit 2
	}
	publish "$2" "$3"
	;;
*)
	echo "Usage: $0 fetch <dir> | publish <dir> <message>" >&2
	exit 2
	;;
esac
