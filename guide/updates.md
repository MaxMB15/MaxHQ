<!--
SPDX-License-Identifier: MIT
Copyright (c) 2026 Max Boksem
-->

# Updates

How to keep the app, the phone app, maxd on your other devices and their agent CLIs up to date, and how to see which versions you run.

## Update the app
<!-- id: updates/app -->
<!-- covers: settings/updates -->

Settings › Updates shows the app's version and whether a newer one is out. Click Check now to look, and Update now to install it.

1. Open Settings and find the Updates card, under General.
2. Read the Version row. It says MaxHQ is up to date, or which version is available.
3. Click What's new to read about it, then Update now.

MaxHQ downloads the update, puts it in place and restarts. On Windows, the setup that installed MaxHQ runs again to do it, the NSIS setup for one user or the MSI for everyone on the PC. With Check for updates automatically on, it checks a little after it opens and then every few hours, and asks with a window you can answer with Update now or Later.

## Check for updates from the status bar
<!-- id: updates/status-bar -->

The thin bar at the bottom of the window shows MaxHQ's version and protocol, with a button beside them to check for an update or install one.

- Click the round arrow, Check for updates. It spins while it looks, then says "Up to date" for a moment, or "Couldn't check" with the reason on hover.
- When an update is out, the arrow turns into Update. Hover it for the version, and click it to open the update window, even after you picked Later there.
- A copy built from source can't update, so the button is grayed: "Updates come with release builds. This copy was built from source."

The button checks only when you click it. Check for updates automatically in Settings › Updates does the checks on a timer.

## Fix an app that won't update itself
<!-- id: updates/cant-update -->
<!-- covers: settings/updates -->

The Version row in Settings › Updates says why when MaxHQ can't update itself. Most often it runs from the wrong place.

On a Mac:

- "Running from its disk image": drag MaxHQ to Applications and open it from there.
- "A temporary copy": macOS runs a copy because you opened it where it was downloaded. Move it to Applications and open it from there.
- "Only from the Applications folder": move it there.

On Linux:

- "Installed from a package": a .deb or .rpm belongs to its package manager. Get the new package from MaxHQ's releases page.
- "Can't replace its AppImage in this folder": move the AppImage to a folder you can write to, like ~/Applications.

A copy you built yourself says "Built from source" and doesn't update. Build the new version the same way. On Windows and Linux, a copy moved somewhere by hand says the same, so install it with its setup or run the AppImage instead.

When a check fails, the row says why. Click Check now to try again.

## Update maxd on your other devices
<!-- id: updates/everything -->

When a device's maxd or an agent CLI waits for you to update it, the bottom of the sidebar's Devices view shows it, such as "Update 2 devices and 3 CLIs", with Update everything. With nothing to update, it doesn't show.

What counts, on connected devices only:

- A device whose maxd isn't the build this app carries. A device running a newer maxd than the app doesn't count, since the app's build would take it back. Update the app instead.
- An agent CLI with a newer version out. One on Automatic counts only when its update failed, since the rest install by themselves, and one you turned Off doesn't count.
- An agent CLI MaxHQ can't update, such as one from Homebrew. The line counts them too and says how many they are, such as "5 CLIs, 2 by hand", and its list has the command for each. With only those left, Hide puts the line away until a newer version is out.

1. Click the summary to see this app's version and what each device gets: maxd, Claude or Codex.
2. Click Update everything.
3. Watch each device go through its steps, such as uploading and restarting, until it's done.
4. If one fails, click Retry, or Dismiss to close the list.

A device marked "doesn't check signatures" runs an older maxd that installs what it's sent. When the maxd would be one no release signed, MaxHQ asks first, and sends it only after Install anyway.

## Keep the agent CLIs up to date
<!-- id: updates/clis -->
<!-- covers: settings/clis -->

Claude Code and Codex update by themselves on every device, in the workspaces MaxHQ made there too. A new model usually comes with a new version of the CLI, so this is also how it gets into the model picker. Each device looks for new versions every hour.

Settings › Agent CLIs lists every device with its CLIs: the version each has, whether a newer one is out, and how it updates. A device's own page has the same card for that device, and so does the phone, in its Settings and on the device's page.

Pick how a CLI updates on a device:

- Automatic, the default, installs each new version by itself. The bell tells you when one brought new models or couldn't install, and your phones get a push about it.
- Ask shows when a new version is out, and you press Update.
- Off leaves it alone.

Check now looks for new versions at once. Update all updates every CLI that's behind.

A CLI that npm or another package manager installed is gone for a moment while it's replaced. So MaxHQ waits until no agent on it is in the middle of a turn, and one you start then waits for it. With npm the download comes first. When a new version is missing or doesn't start afterward, MaxHQ puts the one before it back and tries again a day later.

A CLI MaxHQ can't update, such as one from Homebrew, shows the command to run, with Copy command. Cursor's CLI updates itself. When a device has other copies of a CLI that agents don't use, the row lists where they are.

If a new version gives you trouble, click Roll back to put the one before it back. MaxHQ then leaves that version out and installs the next one as usual. Not every CLI can roll back.

An agent keeps the CLI it started with. Restart idle agents on a new version after says how long one sits idle before it moves to the new one, 10 minutes unless you pick another time. Its conversation stays. An agent with a turn, a prompt or a command of its own running isn't touched. Pick Never to move them only yourself.

## Get a new model you don't see
<!-- id: updates/new-models -->

The models in the picker come from the agent's CLI, so a missing model usually means an old CLI.

- When a newer version of the CLI is out, the model picker says so at its end, with Update. The New agent form says it under Model.
- When an agent still runs an older CLI than the one installed, the model in its composer has a dot. Open the model picker and click Restart CLI now to move the agent at once. The same button is in its right-click menu.

## Update the phone app
<!-- id: updates/phone -->

The phone app looks for a newer build itself. Its About card, in the phone's Settings, shows where that stands.

- Version is the build you run. Newest is the newest release's build for this phone, with when it last looked.
- When a newer one is out, Newest has Update in TestFlight on an iPhone. On Android it reads Install update when the app can install the new APK itself, and Download update otherwise.
- Check for updates, Also when the app opens, looks each time the app opens or comes back, at most once an hour. Check now looks at once.
- A build you made yourself says "This build doesn't look for updates." Build the new version the same way.

A newer build also shows a banner over the agent list, such as "MaxHQ 0.1.12 is ready", with Open, or Install when the app installs the APK itself, and Dismiss, which hides it for that version. When a device's maxd and the phone share no protocol, a banner names the device. "needs a newer app" means update the phone. "runs an older MaxHQ" means update MaxHQ on that device.

## See which versions you run
<!-- id: updates/versions -->
<!-- covers: settings/updates -->

The app's version is on the Version row in Settings › Updates. Each device's maxd version shows on its page, once MaxHQ connects to it.

- The app: Settings › Updates, or "This app" in the sidebar's update list while one shows.
- maxd on a device: open its page from the Devices view. The connection card says which maxd answers.
- An agent CLI: Settings › Agent CLIs, which the Updates card opens too, or the Agent CLIs card on the device's page.

When a device's maxd is older than the app, some features say they need a newer maxd. Update it with Update everything.
