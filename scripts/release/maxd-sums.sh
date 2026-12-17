#!/bin/sh
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Max Boksem

# Writes SHA256SUMS for the maxd binaries a release carries as assets, in
# the folder that holds them, and prints the assets to upload, one per line,
# SHA256SUMS last. The app checks a maxd it downloads against its line.
#
#   sh scripts/release/maxd-sums.sh [--macs] <dir>
#
# Both Linux maxd must be there. Each Windows maxd (bundles.mjs maxd names
# them) is added when it's there, and left out with a warning when its build
# failed, so the Linux and Mac release goes out without it.
#
# --macs is for the release itself, not for the fleet the Windows and Linux
# apps carry, which is written before the Macs are signed. It adds what
# mac-maxd.sh made for each Mac: its maxd, its signed list and the .sig,
# which must all be there and belong together, and its .pkg, left out with a
# warning when there's none. The lists have no line in SHA256SUMS, since
# their signature is what vouches for them.

set -eu

RELEASE=$(cd "$(dirname "$0")" && pwd)
. "$RELEASE/lib.sh"

macs=
if [ "${1:-}" = --macs ]; then
	macs=1
	shift
fi
[ $# -eq 1 ] || die "usage: maxd-sums.sh [--macs] <dir>"
dir=$1
[ -d "$dir" ] || die "$dir isn't a folder"

names=""
for name in maxd-x86_64-unknown-linux-musl maxd-aarch64-unknown-linux-musl; do
	[ -f "$dir/$name" ] || die "$dir has no $name"
	names="$names $name"
done
for name in $(node "$RELEASE/bundles.mjs" maxd); do
	if [ -f "$dir/$name" ]; then
		names="$names $name"
	else
		warn "$dir has no $name, so the release goes out without it."
	fi
done
lists=""
if [ -n "$macs" ]; then
	version=$(node "$RELEASE/version.mjs" get)
	table=$(node "$RELEASE/bundles.mjs" macs)
	while read -r target arch; do
		name=maxd-$target
		list=maxd-release-$target.json
		for file in "$name" "$list" "$list.sig"; do
			[ -s "$dir/$file" ] || die "$dir has no $file"
		done
		node "$RELEASE/maxd-release.mjs" --check --version "$version" --out "$dir/$list" \
			"$name=$dir/$name" >&2
		names="$names $name"
		lists="$lists $list $list.sig"
		if [ -f "$dir/maxd_$arch.pkg" ]; then
			names="$names maxd_$arch.pkg"
		else
			warn "$dir has no maxd_$arch.pkg, so the release goes out without it."
		fi
	done <<EOF
$table
EOF
fi

if command -v sha256sum > /dev/null 2>&1; then
	sum() { sha256sum "$@"; }
else
	sum() { shasum -a 256 "$@"; }
fi
# shellcheck disable=SC2086 # $names is a list of plain file names
(cd "$dir" && sum $names > SHA256SUMS)
cat "$dir/SHA256SUMS" >&2
for name in $names $lists SHA256SUMS; do echo "$name"; done
