#!/bin/sh
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Max Boksem

# Builds model.swift into a library of its own, which the app opens the
# first time it needs the model. Linked into the app, macOS would load the
# model's framework at every launch, also for someone who never uses it.
#
#   sh crates/system-model/build-model.sh OUT.dylib [arm64|x86_64]
#
# Every part that needs macOS 26 is behind an availability check, so the
# library opens on macOS 15 too. With an Xcode from before macOS 26 it
# builds without the framework and says there's no model.
#
# An app built with a newer Xcode gets that macOS's look, so a release keeps
# its own and names a newer one for this file alone in MAXHQ_MODEL_XCODE,
# such as /Applications/Xcode_26.3.app/Contents/Developer.

set -eu

out=${1:?where the library goes}
arch=${2:-$(uname -m)}
here=$(cd "$(dirname "$0")" && pwd)

if [ -n "${MAXHQ_MODEL_XCODE:-}" ]; then
	export DEVELOPER_DIR="$MAXHQ_MODEL_XCODE"
fi
# Whoever runs this may name another Xcode's SDK.
unset SDKROOT

xcrun --sdk macosx swiftc -parse-as-library -emit-library -O \
	-module-name MaxHQSystemModel -target "$arch-apple-macosx15.0" \
	-module-cache-path "$(dirname "$out")/swift-modules" \
	-Xlinker -install_name -Xlinker "@rpath/$(basename "$out")" \
	-o "$out" "$here/src/model.swift"
