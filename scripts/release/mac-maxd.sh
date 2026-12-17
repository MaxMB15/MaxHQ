#!/bin/sh
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Max Boksem

# Makes the files a release carries for a Mac without the MaxHQ app, from a
# maxd package-macos.sh has signed, for the CPU that maxd is built for:
#
#   maxd-<target>               the maxd itself, byte for byte
#   maxd-release-<target>.json  the signed list that has its sha256, as the
#                               Mac app carries it, and its .sig. The app
#                               checks a maxd it fetches for a Mac with these.
#   maxd_<arch>.pkg             an installer for someone who wants a file to
#                               open: it puts that maxd in their home folder
#                               and starts it, as them and not as root
#
#   sh scripts/release/mac-maxd.sh [--notarize] <maxd> <maxd-release.json> <out dir>
#
# The list's .sig is beside it. MAXHQ_UNSIGNED_UPDATES=1 lets it be missing.
#
# The .pkg is signed with MAXHQ_INSTALLER_IDENTITY, or else
# APPLE_INSTALLER_IDENTITY: the name of a Developer ID Installer identity,
# another certificate than the one that signs code. Without one it's left
# unsigned, which only a test wants, so with --notarize no .pkg is made then:
# Apple notarizes no unsigned package, and Gatekeeper would turn it away.
# --notarize has notarize.sh notarize and staple the .pkg. The maxd needs no
# round of its own: Apple makes a ticket for each program in what it
# notarizes, and the same maxd is in the app.

set -eu

RELEASE=$(cd "$(dirname "$0")" && pwd)
. "$RELEASE/lib.sh"

notarize=0
if [ "${1:-}" = --notarize ]; then
	notarize=1
	shift
fi
[ $# -eq 3 ] || die "usage: mac-maxd.sh [--notarize] <maxd> <maxd-release.json> <out dir>"
maxd=$1 list=$2 out=$3
[ "$(uname -s)" = Darwin ] || die "this makes a Mac installer, so it runs on macOS only"

cpu=$(lipo -archs "$maxd")
case "$cpu" in
arm64) target=aarch64-apple-darwin ;;
x86_64) target=x86_64-apple-darwin ;;
*) die "$maxd is for $cpu, not for one Mac CPU" ;;
esac
arch=$(node "$RELEASE/bundles.mjs" macs | sed -n "s/^$target //p")
version=$(node "$RELEASE/version.mjs" get)

# The bytes that ship are the signed ones the signed list names.
codesign --verify --strict "$maxd"
node "$RELEASE/maxd-release.mjs" --check --version "$version" --out "$list" "maxd-$target=$maxd"
if [ ! -s "$list.sig" ] && [ "${MAXHQ_UNSIGNED_UPDATES:-}" != 1 ]; then
	die "$list has no .sig"
fi

mkdir -p "$out"
published=$out/maxd-release-$target.json
pkg=$out/maxd_$arch.pkg
rm -f "$out/maxd-$target" "$published" "$published.sig" "$pkg"
install -m 0755 "$maxd" "$out/maxd-$target"
cp "$list" "$published"
if [ -s "$list.sig" ]; then cp "$list.sig" "$published.sig"; fi

installer=${MAXHQ_INSTALLER_IDENTITY:-${APPLE_INSTALLER_IDENTITY:-}}
if [ "$notarize" = 1 ] && [ -z "$installer" ]; then
	warn "There's no Developer ID Installer certificate, so there's no maxd_$arch.pkg. .github/RELEASING.md says how to make one."
	exit 0
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/scripts"
install -m 0755 "$RELEASE/maxd-pkg/scripts/postinstall" "$work/scripts/postinstall"
install -m 0755 "$maxd" "$work/scripts/maxd"
cp "$RELEASE/../../crates/client/src/setup/install.sh" "$work/scripts/install.sh"
echo "$(shasum -a 256 "$maxd" | cut -d' ' -f1) $version" >"$work/scripts/release"

minimum=$(node -p 'require(process.argv[1]).bundle.macOS.minimumSystemVersion' \
	"$RELEASE/../../apps/desktop/src-tauri/tauri.conf.json")
sed -e "s/@VERSION@/$version/g" -e "s/@ARCH@/$arch/g" -e "s/@MINIMUM@/$minimum/g" \
	"$RELEASE/maxd-pkg/distribution.xml" >"$work/distribution.xml"

# maxd travels with the scripts and not as the package's payload: Installer
# would put a payload's folders there with its own rights on them, and
# ~/.local is often there already.
pkgbuild --quiet --nopayload --scripts "$work/scripts" --identifier com.maxagenthq.maxd.pkg \
	--version "$version" "$work/maxd.pkg"
set --
if [ -n "$installer" ]; then set -- --sign "$installer" --timestamp; fi
productbuild --quiet --distribution "$work/distribution.xml" --package-path "$work" \
	--resources "$RELEASE/maxd-pkg/resources" "$@" "$pkg"
if [ "$notarize" = 1 ]; then sh "$RELEASE/notarize.sh" "$pkg"; fi
echo "Made $(basename "$pkg"), maxd-$target and $(basename "$published")."
