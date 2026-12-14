#!/bin/sh
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Max Boksem

# Makes a folder of maxd builds the fleet the Windows and Linux apps carry:
# SHA256SUMS (maxd-sums.sh), maxd-release.json for this checkout's version
# (maxd-release.mjs) and its .sig with the update key, as package-macos.sh
# writes them into the Mac app. package-desktop.mjs --fleet then puts the
# folder into the installers. It needs Node and nothing else, prints the
# folder's files on stdout, one per line, and the rest on stderr.
#
#   sh scripts/release/fleet-manifest.sh [--unsigned] <dir>
#
# <dir> holds both Linux maxd, which must be there, and each Windows maxd
# that built. One whose build failed is left out with a warning, so the
# Linux app still ships. The keys come from the environment, as
# sign-desktop.sh reads them: TAURI_SIGNING_PRIVATE_KEY and the rest (see
# sign.mjs), and MAXHQ_UPDATE_KEY=next to sign with the next key.
#
# --unsigned writes no .sig and needs no key. The release's fleet job runs
# it so before the app builds, which then wait for no approval, and
# sign-desktop runs it again with the key after them, checks it wrote the
# same maxd-release.json the installers carry, and uploads it with its .sig
# beside them, where the app fetches the signature. The dry run does the
# same with a throwaway key. MAXHQ_UNSIGNED_UPDATES=1 also writes no .sig,
# with a warning, for a local build without the key; Update everything then
# asks before it sends those builds.

set -eu

RELEASE=$(cd "$(dirname "$0")" && pwd)
. "$RELEASE/lib.sh"

unsigned=
if [ "${1:-}" = --unsigned ]; then
	unsigned=1
	shift
fi
[ $# -eq 1 ] || die "usage: fleet-manifest.sh [--unsigned] <dir>"
dir=$1
[ -d "$dir" ] || die "$dir isn't a folder"

if [ -z "$unsigned" ]; then
	choose_update_key
	if [ "${MAXHQ_UNSIGNED_UPDATES:-}" != 1 ]; then
		check_update_keys "no usable update key; set MAXHQ_UNSIGNED_UPDATES=1 to write the fleet without one" >&2
	fi
fi

version=$(node "$RELEASE/version.mjs" get)
manifest=$dir/maxd-release.json
rm -f "$manifest" "$manifest.sig"
names=$(sh "$RELEASE/maxd-sums.sh" "$dir")
set --
for name in $names; do
	if [ "$name" != SHA256SUMS ]; then set -- "$@" "$name=$dir/$name"; fi
done
node "$RELEASE/maxd-release.mjs" --version "$version" --out "$manifest" "$@" >&2
if [ -z "$unsigned" ]; then update_sign "$manifest" >&2; fi
cat "$manifest" >&2

for name in $names maxd-release.json; do echo "$name"; done
if [ -f "$manifest.sig" ]; then echo maxd-release.json.sig; fi
