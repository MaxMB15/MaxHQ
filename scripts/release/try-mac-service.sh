#!/bin/sh
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Max Boksem

# Takes the maxd that the .pkg just put on a throwaway GitHub runner through
# each way it can start, with the system's real launchd: after a login,
# with the Mac, back again, and gone. The release dry run calls it.
#
# It changes the Mac it runs on, uses sudo, and ends by uninstalling maxd
# and deleting its data, so it refuses to run anywhere but on a GitHub
# Actions macOS runner. Never run it on a Mac of your own.
#
# Nothing here restarts the Mac or logs anyone out, so it can't show that
# maxd comes back by itself before a login, only that launchd runs it as a
# job of the system's, as the person and not as root.

set -eu
. "$(dirname "$0")/lib.sh"

[ "${GITHUB_ACTIONS:-}" = true ] && [ "${RUNNER_OS:-}" = macOS ] ||
	die "this uninstalls maxd and deletes its data, so it only runs on a GitHub Actions macOS runner"
[ "$(uname -s)" = Darwin ] || die "this is for a Mac"

uid=$(id -u)
maxd=$HOME/.local/bin/maxd
agent=$HOME/Library/LaunchAgents/com.maxagenthq.maxd.plist
label=com.maxagenthq.maxd.$uid
daemon=/Library/LaunchDaemons/$label.plist
log=$HOME/Library/Logs/MaxHQ/maxd.log

step() {
	echo "==> $*"
}

# How many `maxd run` the user $1 has.
running() {
	ps -axo uid=,command= | awk -v uid="$1" '/\/maxd run$/ && $1 == uid' | wc -l | tr -d ' '
}

# Waits until the one maxd answers, as this user and not as root, and
# prints its process.
answers() {
	tries=0
	until "$maxd" service status | grep -q '(answering)'; do
		tries=$((tries + 1))
		if [ "$tries" -ge 30 ]; then
			"$maxd" service status || true
			tail -n 40 "$log" || true
			die "maxd doesn't answer"
		fi
		sleep 1
	done
	[ "$(running "$uid")" = 1 ] || die "$(running "$uid") maxd run as this user, not one"
	[ "$(running 0)" = 0 ] || die "a maxd runs as root"
	"$maxd" service status | sed -n 's/^state: running, process //p'
}

with_the_mac() {
	sudo "$maxd" service start-at boot
	[ ! -e "$agent" ] || die "the LaunchAgent is still there, so there are two services"
	[ "$(stat -f '%Su %Lp' "$daemon")" = "root 644" ] || die "$daemon isn't root's alone to change"
	sudo plutil -lint "$daemon"
	answers >/dev/null
	sudo launchctl print "system/$label" | grep -E '^[[:space:]]*(state|username) = '
	[ "$(stat -f %u "$log")" = "$uid" ] || die "maxd's log isn't this user's"
}

if ! launchctl print "gui/$uid" >/dev/null 2>&1; then
	echo "::notice::Nobody is logged in at this runner's screen, so only starting with the Mac is tried."
	with_the_mac
	sudo "$maxd" service uninstall --delete-data
	exit 0
fi

step "After a login"
answers >/dev/null
[ -e "$agent" ] || die "there's no LaunchAgent"

step "With the Mac"
with_the_mac

step "Restarted by maxd itself, without sudo"
before=$(answers)
"$maxd" service restart
sleep 2
[ "$(answers)" != "$before" ] || die "it's the same process after a restart"

step "Back to after a login"
sudo "$maxd" service start-at login
[ ! -e "$daemon" ] || die "the LaunchDaemon is still there"
[ "$(stat -f %u "$agent")" = "$uid" ] || die "the LaunchAgent isn't this user's"
answers >/dev/null

step "With the Mac again, then uninstalled"
with_the_mac
if "$maxd" service uninstall; then die "it uninstalled without an admin"; fi
sudo "$maxd" service uninstall --delete-data
[ ! -e "$daemon" ] && [ ! -e "$agent" ] || die "a service file is left"
[ "$(running "$uid")" = 0 ] || die "maxd still runs"
echo "maxd started each way it can, and went."
