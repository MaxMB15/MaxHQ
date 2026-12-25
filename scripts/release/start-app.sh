#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Max Boksem

# Starts the desktop app on a CI runner and fails if it opens no window
# within two minutes or doesn't last one, as CI's desktop-windows job does in
# PowerShell. It keeps what the app logged and two screenshots, so a person
# can see that the app drew.
#
#   bash scripts/release/start-app.sh <folder> <command> [args...]
#
# On Linux it runs under a virtual screen and needs xdotool and ImageMagick:
#
#   xvfb-run -a dbus-run-session -- bash scripts/release/start-app.sh ...

set -euo pipefail

. "$(cd "$(dirname "$0")" && pwd)/lib.sh"

[[ $# -ge 2 ]] || die "usage: start-app.sh <folder> <command> [args...]"
out=$1
shift
mkdir -p "$out"

# Whether the app, process $1, has a window on the screen. On a Mac the list
# of windows and their owners needs no permission, unlike their titles.
has_window() {
	if [[ "$(uname -s)" == Darwin ]]; then
		"$out/windows" "$1"
	else
		xdotool search --onlyvisible --pid "$1" > /dev/null 2>&1
	fi
}

save_screen() {
	if [[ "$(uname -s)" == Darwin ]]; then
		screencapture -x "$out/$1" || warn "couldn't take a screenshot"
	else
		import -window root "$out/$1" || warn "couldn't take a screenshot"
	fi
}

if [[ "$(uname -s)" == Darwin ]]; then
	cat > "$out/windows.swift" <<-'SWIFT'
		import CoreGraphics
		let app = Int(CommandLine.arguments[1])!
		let all = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as! [[String: Any]]
		let own = all.filter { ($0["kCGWindowOwnerPID"] as? Int) == app && ($0["kCGWindowLayer"] as? Int) == 0 }
		exit(own.isEmpty ? 1 : 0)
	SWIFT
	swiftc -o "$out/windows" "$out/windows.swift"
fi

"$@" > "$out/app-out.log" 2> "$out/app-err.log" &
app=$!

# Says how the app ended, with the end of its log, and stops this script.
ended() {
	local code=0
	wait "$app" || code=$?
	save_screen exited.png
	tail -n 30 "$out/app-out.log" "$out/app-err.log" >&2
	die "The app quit $1, with $code."
}
lasts() { kill -0 "$app" 2> /dev/null; }

for ((second = 0; ; second++)); do
	lasts || ended "before its window opened"
	has_window "$app" && break
	if ((second == 120)); then
		save_screen no-window.png
		kill "$app"
		die "The app opened no window within two minutes."
	fi
	sleep 1
done
echo "The window opened after $second s."

# The first screenshot is taken once the page has had time to load, the
# second after the minute the app must last.
sleep 20
save_screen window.png
sleep 40
save_screen a-minute-later.png
lasts || ended "within a minute"
echo "The app still runs after a minute."
kill "$app"
wait "$app" || true
rm -f "$out/windows" "$out/windows.swift"
