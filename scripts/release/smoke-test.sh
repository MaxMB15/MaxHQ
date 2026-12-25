#!/bin/sh
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Max Boksem

# Checks a packaged MaxHQ.app on the Mac that built it. It fails when:
#
# - a file the release layout names is missing from the bundle
# - a Mac binary in the app has no code for this Mac's CPU
# - a Mac binary links a library from Homebrew, MacPorts or /usr/local by its
#   full path, which a user's Mac won't have
# - Contents/MacOS/maxd doesn't print its version, maxhq-speech can't load its
#   engine, or the model's library doesn't open, unless --no-run
# - a Linux maxd isn't listed in SHA256SUMS with its own sum, or isn't in
#   maxd-release.json with it
# - with --require-updates, the app has no update endpoint for
#   $MAXHQ_UPDATE_MANIFEST (default latest.json)
# - with MAXHQ_UPDATE_PUBKEY set, the app or its maxd doesn't hold that key
# - the Mac maxd's sum isn't the one maxd-release.json lists
#
# It doesn't start the app. With --no-run it runs nothing from the bundle,
# for the release's signing job, which mustn't run code it signs.
#
#   sh scripts/release/smoke-test.sh path/to/MaxHQ.app [--require-linux] [--require-sig] [--require-updates] [--no-run]

set -eu

app=${1:?usage: smoke-test.sh <MaxHQ.app> [--require-linux] [--require-sig] [--require-updates] [--no-run]}
shift
require_linux=0
require_sig=0
require_updates=0
run=1
for flag in "$@"; do
	case "$flag" in
	--require-linux) require_linux=1 ;;
	--require-sig) require_sig=1 ;;
	--require-updates) require_updates=1 ;;
	--no-run) run=0 ;;
	*)
		echo "smoke-test.sh: unknown argument $flag" >&2
		exit 2
		;;
	esac
done

failed=0
fail() {
	echo "Error: $*" >&2
	failed=1
}

cpu=$(uname -m)
case "$cpu" in
arm64) mac_target=aarch64-apple-darwin ;;
x86_64) mac_target=x86_64-apple-darwin ;;
*) mac_target=unknown ;;
esac
macos=$app/Contents/MacOS
resources=$app/Contents/Resources
manifest=$resources/maxd-release.json

model_library=$app/Contents/Frameworks/libmaxhq_system_model.dylib

set -- "$macos/maxhq-desktop" "$macos/maxd" "$macos/maxd-vm" "$model_library" "$manifest"
# Only Apple silicon has speech to text.
if [ "$cpu" = arm64 ]; then
	set -- "$@" "$macos/maxhq-speech" "$app/Contents/Frameworks/libtranscribe.dylib"
fi
for f in "$@"; do
	[ -f "$f" ] || fail "${f#"$app"/} is missing"
done
# An Xcode from before macOS 26 builds it without the framework, and then
# the app can't suggest replies. That's fine for a local build only.
if [ "$require_sig" = 1 ] && [ -f "$model_library" ] &&
	! otool -L "$model_library" | grep -q FoundationModels.framework; then
	fail "the model's library has no FoundationModels; build it with MAXHQ_MODEL_XCODE set"
fi
if [ "$require_sig" = 1 ] && [ ! -s "$manifest.sig" ]; then
	fail "Contents/Resources/maxd-release.json.sig is missing"
fi
# The updater's endpoint goes in at build time (MAXHQ_RELEASES_REPO), and
# without it the app never looks for an update.
updates=${MAXHQ_UPDATE_MANIFEST:-latest.json}
if [ "$require_updates" = 1 ] && ! grep -aqF "/releases/latest/download/$updates" "$macos/maxhq-desktop"; then
	fail "the app has no update endpoint for $updates; build it with MAXHQ_RELEASES_REPO set"
fi
# During a key change the app's updater and maxd both hold the next key.
if [ -n "${MAXHQ_UPDATE_PUBKEY:-}" ]; then
	for f in maxhq-desktop maxd; do
		grep -aqF "$MAXHQ_UPDATE_PUBKEY" "$macos/$f" || fail "Contents/MacOS/$f doesn't hold MAXHQ_UPDATE_PUBKEY"
	done
fi

# Each Mach-O binary in the bundle, one path per line. The bundle's paths
# have no newlines.
machos=$(find "$app/Contents" -type f -exec sh -c 'file -b "$1" | grep -q "^Mach-O"' sh {} \; -print)
[ -n "$machos" ] || fail "found no Mac binaries in $app"
echo "Checking $(printf '%s\n' "$machos" | grep -c .) Mac binaries for $cpu"
outside='^(/opt/homebrew|/opt/local|/usr/local)/'
while IFS= read -r f; do
	[ -n "$f" ] || continue
	rel=${f#"$app"/}
	archs=$(lipo -archs "$f")
	case " $archs " in
	*" $cpu "*) ;;
	*) fail "$rel is built for $archs, not $cpu" ;;
	esac
	for lib in $(otool -L "$f" | awk 'NR > 1 { print $1 }' | grep -E "$outside" || true); do
		fail "$rel links $lib"
	done
done <<EOF
$machos
EOF

if [ "$run" = 1 ] && [ -x "$macos/maxd" ]; then
	if version=$(env -u DYLD_LIBRARY_PATH -u DYLD_FALLBACK_LIBRARY_PATH "$macos/maxd" --version); then
		echo "maxd --version: $version"
	else
		fail "Contents/MacOS/maxd --version failed"
	fi
	# Loads the engine as macOS lets the signed helper load it.
	if [ "$cpu" != arm64 ]; then
		echo "maxhq-speech: not on an Intel Mac"
	elif engine=$("$macos/maxhq-speech" check); then
		echo "maxhq-speech: $engine"
	else
		fail "Contents/MacOS/maxhq-speech can't load the engine in Contents/Frameworks"
	fi
fi
# The app opens this library only once suggested replies are on, on a Mac with
# the model, so starting the app says nothing about it. The state it gives is
# a number, also on a Mac without the model.
if [ "$run" = 1 ] && [ -f "$model_library" ]; then
	if state=$(xcrun python3 -c 'import ctypes, sys
print(ctypes.CDLL(sys.argv[1]).maxhq_system_model_state())' "$model_library"); then
		echo "the model's library opens, and gives state $state"
	else
		fail "${model_library#"$app"/} doesn't open"
	fi
fi

# The sum a manifest or SHA256SUMS lists for a name.
listed() {
	node -e 'const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
		process.stdout.write(m.binaries[process.argv[2]] ?? "")' "$manifest" "$1"
}
sum_of() { shasum -a 256 "$1" | cut -d' ' -f1; }

if [ -f "$manifest" ]; then
	[ "$(listed "maxd-$mac_target")" = "$(sum_of "$macos/maxd")" ] ||
		fail "maxd-release.json doesn't list Contents/MacOS/maxd's sum under maxd-$mac_target"
fi
for cpu_name in x86_64 aarch64; do
	name=maxd-$cpu_name-unknown-linux-musl
	f=$resources/$name
	if [ ! -f "$f" ]; then
		[ "$require_linux" = 1 ] && fail "Contents/Resources/$name is missing"
		continue
	fi
	sum=$(sum_of "$f")
	grep -qx "$sum  $name" "$resources/SHA256SUMS" 2>/dev/null ||
		fail "SHA256SUMS doesn't list $name with its sum"
	[ "$(listed "$name")" = "$sum" ] || fail "maxd-release.json doesn't list $name with its sum"
done

if [ "$failed" = 1 ]; then
	exit 1
fi
echo "$(basename "$app") has the release layout, and its binaries run on $cpu."
