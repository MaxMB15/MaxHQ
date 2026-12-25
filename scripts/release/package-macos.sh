#!/bin/sh
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Max Boksem

# Builds MaxHQ.app for this Mac's CPU with everything a release carries in it,
# then the DMG, the updater archive, and the files for a Mac without the app.
# The release workflow runs `build` in a job with no secret and `assemble` in
# a separate signing job, which runs nothing the build made. A local build
# can run both.
#
#   sh scripts/release/package-macos.sh [build|assemble|all|maxd] [options]
#
# build      cargo build of maxd and maxd-vm, on Apple silicon also
#            maxhq-speech with the pinned speech engine (speech-engine.mjs),
#            the library that runs macOS's own model (crates/system-model),
#            then `tauri build --bundles app`. It never sees a signing key or
#            Apple secret.
# assemble   puts the binaries in the app and signs everything, in this order:
#            codesign maxd, maxd-vm, maxhq-speech and the libraries of the
#            speech engine and the model, add the Linux maxd and SHA256SUMS
#            to Resources, write and sign maxd-release.json, codesign the app,
#            notarize and staple it, make the DMG (signed, notarized and
#            stapled), then the updater archive and its .sig, and last
#            this CPU's maxd on its own (mac-maxd.sh): the same bytes as in
#            the app, the app's signed maxd-release.json and a .pkg.
# all        both (the default).
# maxd       builds maxd alone and makes only those last files, with a list
#            that names only it, to try the .pkg.
#
# Options:
#   --linux-dir DIR   folder holding maxd-x86_64-unknown-linux-musl and
#                     maxd-aarch64-unknown-linux-musl. A missing one is skipped
#                     with a warning.
#   --require-linux   fail instead when either Linux binary is missing.
#   --notarize        notarize and staple the app, the DMG and the .pkg. Needs
#                     APPLE_API_KEY, APPLE_API_ISSUER and APPLE_API_KEY_PATH.
#   --out DIR         where the files to ship go. Default
#                     target/release/bundle/release.
#
# Environment:
#   MAXHQ_SIGN_IDENTITY, or else APPLE_SIGNING_IDENTITY: the codesign
#     identity. Without either, everything is signed ad hoc (`-`).
#   MAXHQ_INSTALLER_IDENTITY, or else APPLE_INSTALLER_IDENTITY: the identity
#     that signs the .pkg (see mac-maxd.sh).
#   TAURI_SIGNING_PRIVATE_KEY, or TAURI_SIGNING_PRIVATE_KEY_PATH, and
#     TAURI_SIGNING_PRIVATE_KEY_PASSWORD: the update key that signs
#     maxd-release.json and the updater archive (see sign.mjs). The same
#     names ending in _NEXT hold the next key during a key change.
#   MAXHQ_UPDATE_KEY=next: sign with the next key instead of the current
#     one. MAXHQ_BRIDGE=1: sign with the current key, and also sign the
#     updater archive with the next key, into <archive>.next.sig. A key
#     change's steps are in .github/RELEASING.md.
#   MAXHQ_RELEASES_REPO: the GitHub repository, as owner/name, whose
#     releases the app updates from. The build writes its
#     releases/latest/download/<manifest> into the updater's endpoints.
#     Without it the app can't look for updates.
#   MAXHQ_UPDATE_MANIFEST: that manifest's name. Default latest.json.
#   MAXHQ_UPDATE_PUBKEY: the public key the app's updater trusts, when it
#     isn't the one in tauri.conf.json.
#   MAXHQ_UNSIGNED_UPDATES=1: skip both update-key signatures, for a local
#     build without the key. Update everything then asks before it sends
#     this bundle's maxd to other devices.
#   MAXHQ_MODEL_XCODE: the Xcode that builds the model's library, when it
#     isn't the one in use (see crates/system-model/build-model.sh).
#   CARGO_TARGET_DIR: as cargo reads it. Default target/.

set -eu

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
RELEASE=$ROOT/scripts/release
. "$RELEASE/lib.sh"
. "$RELEASE/retry.sh"

phase=all
case "${1:-}" in
build | assemble | all | maxd)
	phase=$1
	shift
	;;
esac
linux_dir=
require_linux=0
notarize=0
target_dir=${CARGO_TARGET_DIR:-$ROOT/target}
out=$target_dir/release/bundle/release
while [ $# -gt 0 ]; do
	case "$1" in
	--linux-dir)
		linux_dir=${2:?--linux-dir needs a folder}
		shift 2
		;;
	--require-linux)
		require_linux=1
		shift
		;;
	--notarize)
		notarize=1
		shift
		;;
	--out)
		out=${2:?--out needs a folder}
		shift 2
		;;
	*)
		echo "package-macos.sh: unknown argument $1" >&2
		exit 2
		;;
	esac
done

note() { printf '==> %s\n' "$*"; }

[ "$(uname -s)" = Darwin ] || die "this builds the Mac app, so it runs on macOS only"
case "$(uname -m)" in
arm64)
	arch=aarch64
	mac_target=aarch64-apple-darwin
	;;
x86_64)
	arch=x64
	mac_target=x86_64-apple-darwin
	;;
*) die "unknown CPU $(uname -m)" ;;
esac

app=$target_dir/release/bundle/macos/MaxHQ.app
# The speech helper with its engine. Empty on an Intel Mac, whose CPU is too
# slow for speech to text (crates/speech/src/pins.json).
speech=$target_dir/release/speech
model_library=$target_dir/release/libmaxhq_system_model.dylib

# Runs a build command in the checkout. No signing key or Apple secret
# reaches it, since a build runs every package's scripts. Tauri would sign
# and notarize with the Apple ones, before everything is in the bundle.
without_keys() {
	(cd "$ROOT" && env -u APPLE_SIGNING_IDENTITY -u APPLE_CERTIFICATE -u APPLE_CERTIFICATE_PASSWORD \
		-u APPLE_API_KEY -u APPLE_API_ISSUER -u APPLE_API_KEY_PATH -u APPLE_ID -u APPLE_PASSWORD \
		-u TAURI_SIGNING_PRIVATE_KEY -u TAURI_SIGNING_PRIVATE_KEY_PATH \
		-u TAURI_SIGNING_PRIVATE_KEY_PASSWORD "$@")
}

build() {
	note "Building maxd, maxd-vm and MaxHQ.app"
	without_keys cargo build --release --locked -p maxd -p maxhq-vm
	rm -rf "$speech"
	mkdir -p "$speech"
	if [ "$arch" = aarch64 ]; then
		without_keys cargo build --release --locked -p maxhq-speech
		without_keys node "$RELEASE/speech-engine.mjs" fetch --target "$mac_target" --out "$speech"
		install -m 0755 "$target_dir/release/maxhq-speech" "$speech/maxhq-speech"
	fi
	without_keys sh crates/system-model/build-model.sh "$model_library"
	if ! otool -L "$model_library" | grep -q FoundationModels.framework; then
		[ -z "${MAXHQ_MODEL_XCODE:-}" ] || die "$MAXHQ_MODEL_XCODE has no macOS 26 SDK"
		warn "this Xcode has no macOS 26 SDK, so the app can't suggest replies"
	fi
	# The updater archive is made in assemble, after the app is signed.
	# updater-config.mjs checks the updater's endpoint and key.
	config=$(node "$RELEASE/updater-config.mjs") || exit 1
	without_keys pnpm --filter ./apps/desktop exec tauri build --bundles app --config "$config"
	[ -d "$app" ] || die "tauri build made no $app"
}

identity=${MAXHQ_SIGN_IDENTITY:-${APPLE_SIGNING_IDENTITY:--}}

# codesign with the identity, and a secure timestamp unless it's ad hoc.
sign() {
	if [ "$identity" = - ]; then
		codesign --force --sign - "$@"
	else
		codesign --force --sign "$identity" --timestamp "$@"
	fi
}

choose_update_key

# The identity's team, from a throwaway signature, since a release names
# its identity by hash. Empty when signing ad hoc.
team=
read_team() {
	[ "$identity" != - ] || return 0
	probe=$(mktemp -d)
	cp /usr/bin/true "$probe/probe"
	codesign --force --sign "$identity" --timestamp=none "$probe/probe"
	team=$(codesign -dv "$probe/probe" 2>&1 | sed -n 's/^TeamIdentifier=//p')
	rm -rf "$probe"
	case "$team" in
	"" | *[!A-Z0-9]*) die "can't tell which team $identity belongs to" ;;
	esac
}

# Signs code as `id` with the hardened runtime. macOS keeps a privacy
# grant, such as a folder or Full Disk Access, for code that meets the
# designated requirement it had when you allowed it. codesign's default
# names the kind of certificate too, so an Apple Development build and a
# Developer ID build would each ask again for everything the other was
# allowed. This one names the id and the team alone, as maxd's own check
# of the app does.
sign_code() {
	id=$1
	shift
	if [ -n "$team" ]; then
		sign --options runtime --identifier "$id" \
			-r="designated => anchor apple generic and identifier \"$id\" and certificate leaf[subject.OU] = \"$team\"" "$@"
	else
		sign --options runtime --identifier "$id" "$@"
	fi
}

# Fails before anything is signed when a key is missing or can't do its
# part, and sets version and, with an identity, team.
ready_to_sign() {
	if [ "${MAXHQ_UNSIGNED_UPDATES:-}" != 1 ]; then
		check_update_keys "no usable update key; set MAXHQ_UNSIGNED_UPDATES=1 to build without one"
	fi
	if [ "$notarize" = 1 ] && [ "$identity" = - ]; then
		die "--notarize needs a Developer ID identity; Apple won't notarize ad hoc code"
	fi
	version=$(node "$RELEASE/version.mjs" get)
	if [ "$identity" = - ]; then
		note "Signing ad hoc"
	else
		read_team
		note "Signing with $identity, team $team"
	fi
}

# The files for a Mac without the app, from a signed maxd and its list.
own_files() {
	note "Making the files for a Mac without the app"
	set -- "$@" "$out"
	if [ "$notarize" = 1 ]; then set -- --notarize "$@"; fi
	sh "$RELEASE/mac-maxd.sh" "$@"
}

maxd_alone() {
	note "Building maxd"
	without_keys cargo build --release --locked -p maxd
	ready_to_sign
	[ "$notarize" = 0 ] || die "only a maxd that's in a notarized app has Apple's ticket; use assemble"
	stage=$(mktemp -d)
	install -m 0755 "$target_dir/release/maxd" "$stage/maxd"
	sign_code com.maxagenthq.maxd "$stage/maxd"
	node "$RELEASE/maxd-release.mjs" --version "$version" --out "$stage/maxd-release.json" \
		"maxd-$mac_target=$stage/maxd"
	update_sign "$stage/maxd-release.json"
	own_files "$stage/maxd" "$stage/maxd-release.json"
	rm -rf "$stage"
}

# Puts a library in Contents/Frameworks with our signature in place of its
# makers'. The hardened runtime lets a program load only libraries its own
# team signed, so one signed here needs no entitlement to be loaded. Check
# its bytes against a pinned SHA-256 first.
add_library() {
	lib_name=$(basename "$1")
	[ ! -e "$frameworks/$lib_name" ] || die "two parts of the app bring a $lib_name"
	install -m 0755 "$1" "$frameworks/$lib_name"
	sign "$frameworks/$lib_name"
}

# Puts the speech helper, its engine and the voice detection model in the
# app. An ad hoc signature has no team, so a local build's helper goes
# without the hardened runtime.
add_speech() {
	install -m 0755 "$speech/maxhq-speech" "$macos/maxhq-speech"
	if [ -n "$team" ]; then
		sign_code com.maxagenthq.maxhq-speech "$macos/maxhq-speech"
	else
		sign --identifier com.maxagenthq.maxhq-speech "$macos/maxhq-speech"
	fi
	for lib in "$speech"/lib/*.dylib; do add_library "$lib"; done
	mkdir -p "$resources/speech"
	cp "$speech"/*.gguf "$resources/speech/"
	cp -R "$speech/licenses" "$resources/speech/licenses"
}

assemble() {
	[ -d "$app" ] || die "$app doesn't exist; run the build phase first"
	for bin in maxd maxd-vm; do
		[ -f "$target_dir/release/$bin" ] || die "$target_dir/release/$bin doesn't exist; run the build phase first"
	done
	if [ "$arch" = aarch64 ]; then
		[ -f "$speech/maxhq-speech" ] || die "$speech/maxhq-speech doesn't exist; run the build phase first"
		# Nothing gets our signature but the bytes the engine's makers released.
		node "$RELEASE/speech-engine.mjs" check --target "$mac_target" --out "$speech"
	fi
	[ -f "$model_library" ] || die "$model_library doesn't exist; run the build phase first"
	ready_to_sign
	macos=$app/Contents/MacOS
	resources=$app/Contents/Resources
	frameworks=$app/Contents/Frameworks

	# Inner code first, each signed on its own, so its bytes are final before
	# they're hashed. maxd's enrollment check needs the hardened runtime.
	install -m 0755 "$target_dir/release/maxd" "$macos/maxd"
	sign_code com.maxagenthq.maxd "$macos/maxd"
	install -m 0755 "$target_dir/release/maxd-vm" "$macos/maxd-vm"
	sign_code com.maxagenthq.maxd-vm \
		--entitlements "$ROOT/crates/vm/maxd-vm.entitlements" "$macos/maxd-vm"
	# Each part that brings libraries adds its own after this.
	rm -rf "$frameworks" "$resources/speech" "$macos/maxhq-speech"
	mkdir -p "$frameworks"
	if [ "$arch" = aarch64 ]; then add_speech; fi
	# The app opens it when suggested replies are on. The hardened runtime
	# takes it only with the app's own team, so not in an ad hoc build.
	add_library "$model_library"

	set -- "maxd-$mac_target=$macos/maxd"
	rm -f "$resources"/maxd-*-unknown-linux-musl "$resources/SHA256SUMS"
	linux=
	for cpu in x86_64 aarch64; do
		name=maxd-$cpu-unknown-linux-musl
		if [ -n "$linux_dir" ] && [ -f "$linux_dir/$name" ]; then
			install -m 0755 "$linux_dir/$name" "$resources/$name"
			linux="$linux $name"
			set -- "$@" "$name=$resources/$name"
		elif [ "$require_linux" = 1 ]; then
			die "$name is missing from ${linux_dir:-the --linux-dir folder}"
		else
			warn "no $name, so the app can't add or update Linux devices on $cpu"
		fi
	done
	if [ -n "$linux" ]; then
		# shellcheck disable=SC2086 # $linux is a list of plain file names
		(cd "$resources" && shasum -a 256 $linux >SHA256SUMS)
	fi

	note "Writing maxd-release.json for $version"
	manifest=$resources/maxd-release.json
	rm -f "$manifest" "$manifest.sig"
	node "$RELEASE/maxd-release.mjs" --version "$version" --out "$manifest" "$@"
	update_sign "$manifest"

	sign_code com.maxagenthq.maxhq \
		--entitlements "$ROOT/apps/desktop/src-tauri/maxhq.entitlements" "$app"
	codesign --verify --deep --strict "$app"
	if [ "$notarize" = 1 ]; then
		sh "$RELEASE/notarize.sh" "$app"
	fi

	mkdir -p "$out"
	dmg=$out/MaxHQ_$arch.dmg
	note "Making $(basename "$dmg")"
	stage=$(mktemp -d)
	ditto "$app" "$stage/MaxHQ.app"
	ln -s /Applications "$stage/Applications"
	rm -f "$dmg"
	# hdiutil fails now and then with "Resource busy" on hosted runners,
	# where XProtect scans the image as it's made. Those runners are thrown
	# away after the job, so it's stopped there; never on your own Mac.
	if [ "${GITHUB_ACTIONS:-}" = true ]; then
		sudo pkill -9 XProtect >/dev/null 2>&1 || true
	fi
	# Not -quiet, so the log shows why a try failed.
	retry 5 20 hdiutil create -volname MaxHQ -srcfolder "$stage" -ov -format UDZO "$dmg"
	rm -rf "$stage"
	if [ "$identity" != - ]; then
		sign "$dmg"
	fi
	if [ "$notarize" = 1 ]; then
		sh "$RELEASE/notarize.sh" "$dmg"
	fi

	archive=$out/MaxHQ_${version}_$arch.app.tar.gz
	note "Making $(basename "$archive")"
	rm -f "$archive" "$archive.sig" "$archive.next.sig"
	# Without COPYFILE_DISABLE, macOS tar adds ._ files for extended attributes.
	COPYFILE_DISABLE=1 tar -czf "$archive" -C "$(dirname "$app")" MaxHQ.app
	# The signature names the version, and the app's updater installs the
	# archive only as that version.
	update_sign "$archive" --app-version "$version"
	if [ "$bridge" = 1 ] && [ "${MAXHQ_UNSIGNED_UPDATES:-}" != 1 ]; then
		node "$RELEASE/sign.mjs" --next --app-version "$version" --out "$archive.next.sig" "$archive"
	fi

	# After the app is notarized, which is what gives this maxd Apple's ticket.
	own_files "$macos/maxd" "$manifest"

	note "Done"
	echo "  app      $app"
	echo "  dmg      $dmg"
	echo "  updater  $archive"
	echo "  maxd     $out/maxd-$mac_target"
}

case "$phase" in
build) build ;;
assemble) assemble ;;
maxd) maxd_alone ;;
all)
	build
	assemble
	;;
esac
