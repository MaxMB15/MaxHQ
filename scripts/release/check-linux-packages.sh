#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Max Boksem

# Checks the Linux app's packages in a Tauri bundle folder, as CI's
# desktop-linux job and the release's build-linux job both pack them.
#
#   bash scripts/release/check-linux-packages.sh <bundle dir> [<fleet dir>]
#
# The bundle folder is target/<triple>/debug/bundle or
# target/<triple>/release/bundle, holding deb/, rpm/ and appimage/. Each
# package must carry maxd and name WebKitGTK 4.1 and the SSH client, which
# the app needs to reach other devices. The app must not need ALSA's
# library, which nothing on Linux uses: without it installed, the app
# wouldn't start at all. Tauri adds WebKitGTK and GTK itself,
# as a deb package and as the libraries an rpm needs, so
# tauri.linux.conf.json names only the SSH client.
# The desktop entry must be MaxHQ.desktop, the name the dock's launcher count
# is sent to, and name the window's class, so the dock puts the window under
# the app's icon. It needs dpkg-deb and rpm.
#
# With <fleet dir>, the folder fleet-manifest.sh made, each package must also
# carry every file of that fleet in /usr/lib/MaxHQ, the app's resource
# folder, with the same bytes: fleet-files.mjs checks the folder and
# compares. The AppImage is unpacked with its own --appimage-extract, as
# linuxdeploy changes a static-pie maxd in its AppDir and package-desktop.mjs
# packs it again. This part needs Node and bsdtar (libarchive-tools).

set -euo pipefail

RELEASE=$(cd "$(dirname "$0")" && pwd)
. "$RELEASE/lib.sh"

[[ $# -eq 1 || $# -eq 2 ]] || die "usage: check-linux-packages.sh <bundle dir> [<fleet dir>]"
bundle=$1
fleet=${2:-}
shopt -s nullglob
deb=("$bundle"/deb/*.deb)
rpm=("$bundle"/rpm/*.rpm)
[[ ${#deb[@]} -eq 1 ]] || die "$bundle/deb has ${#deb[@]} .deb files, not one."
[[ ${#rpm[@]} -eq 1 ]] || die "$bundle/rpm has ${#rpm[@]} .rpm files, not one."

echo "deb package: $(dpkg-deb --field "${deb[0]}" Package) ($(dpkg-deb --field "${deb[0]}" Architecture))"
depends="$(dpkg-deb --field "${deb[0]}" Depends)"
echo "deb depends: $depends"
for name in libwebkit2gtk-4.1-0 openssh-client; do
	grep -qw -- "$name" <<<"$depends" || die "The .deb doesn't depend on $name."
done
# The deb names its files from the root without a leading ./ or /, so the
# names are matched with those taken off.
files="$(dpkg-deb --fsys-tarfile "${deb[0]}" | tar -t | sed -E 's#^\.?/##')"
echo "deb programs:"
grep '^usr/bin/' <<<"$files" || true
grep -qx 'usr/bin/maxd' <<<"$files" || die "The .deb has no maxd."
app="$(mktemp)"
dpkg-deb --fsys-tarfile "${deb[0]}" | tar -xO --wildcards '*usr/bin/maxhq-desktop' >"$app"
needed="$(readelf -d "$app" | grep NEEDED)" || die "Can't read what the app links."
rm -f "$app"
! grep -q libasound <<<"$needed" || die "The app links libasound."
grep -qx 'usr/share/applications/MaxHQ.desktop' <<<"$files" ||
	die "The .deb has no MaxHQ.desktop."
entry="$(dpkg-deb --fsys-tarfile "${deb[0]}" |
	tar -xO --wildcards '*usr/share/applications/MaxHQ.desktop')"
echo "$entry"
grep -q '^StartupWMClass=' <<<"$entry" || die "MaxHQ.desktop names no window class."

requires="$(rpm -qpR "${rpm[0]}")"
echo "rpm requires: $requires"
for name in 'libwebkit2gtk-4.1.so.0()(64bit)' openssh-clients; do
	grep -qF -- "$name" <<<"$requires" || die "The .rpm doesn't require $name."
done
files="$(rpm -qpl "${rpm[0]}")"
grep -qx '/usr/bin/maxd' <<<"$files" || die "The .rpm has no maxd."

# The app copies maxd out of the AppImage from beside its own program, so
# the AppImage must carry it there.
[[ -x "$bundle/appimage/MaxHQ.AppDir/usr/bin/maxd" ]] ||
	die "The AppImage has no maxd beside the app."
echo "The .deb, the .rpm and the AppImage carry maxd."

[[ -n $fleet ]] || exit 0
unpacked=$(mktemp -d)
trap 'rm -rf "$unpacked"' EXIT
dpkg-deb -x "${deb[0]}" "$unpacked/deb" || die "Can't unpack the .deb."
# bsdtar, not rpm2cpio: rpm2cpio exits 1 without a word on the packages
# Tauri writes, though it writes all of their files.
mkdir "$unpacked/rpm"
bsdtar -xf "${rpm[0]}" -C "$unpacked/rpm" || die "bsdtar can't unpack the .rpm."
appimage=("$bundle"/appimage/*.AppImage)
[[ ${#appimage[@]} -eq 1 ]] || die "$bundle/appimage has ${#appimage[@]} AppImages, not one."
appimage=$(realpath "${appimage[0]}")
(cd "$unpacked" && "$appimage" --appimage-extract >/dev/null) ||
	die "The AppImage can't unpack itself."
for dir in "$unpacked/deb" "$unpacked/rpm" "$unpacked/squashfs-root"; do
	node "$RELEASE/fleet-files.mjs" check "$fleet" "$dir/usr/lib/MaxHQ"
done
echo "The .deb, the .rpm and the AppImage carry the fleet."
