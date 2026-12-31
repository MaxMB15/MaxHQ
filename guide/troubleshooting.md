<!--
SPDX-License-Identifier: MIT
Copyright (c) 2026 Max Boksem
-->

# Troubleshooting

What to do when a device or a phone won't connect, a sign-in runs out, an agent waits on a usage limit or seems stuck, what the agent states mean, and where maxd's log is.

## Fix a device that won't connect
<!-- id: troubleshooting/device-wont-connect -->

A device's page shows where the connection stops. Open it from the Devices view of the sidebar, read the first check that failed, and click Try now.

1. Switch the sidebar from Projects to Devices and click the device.
2. Read the connection card. "Can't reach" names the reason and when it last answered.
3. Under "Where the connection stops", find the first failed check: Net, Tailnet, Peer, SSH, maxd or Agents. Each check runs only if the one above passed. While a try runs after one that failed, its row says why the last one failed.
4. Fix that step, then click Try now to run every check again from the top.

For an SSH route, Copy SSH command lets you try the same login in a terminal. Tailscale is optional, so the Tailnet checks only matter for devices you reach through it. MaxHQ keeps trying in the background meanwhile.

## Fix a phone that can't reach a device
<!-- id: troubleshooting/phone-wont-connect -->

The phone's page for a device shows where its connection stops, the same way the desktop does. Open it from Devices in the phone's header and tap the device.

1. Read Where the connection stops. The first row is This phone's network: online on Wi-Fi or cellular, or offline. Then come Network access, or SSH when the phone reaches the device over SSH, then maxd and Agents. The page names the route it dials, such as Tailnet or Local network with the address.
2. Fix the first row that failed, then tap Try now to run every check again from the top.

When nothing answers at the device's address, the row says what to check:

- A tailnet address needs Tailscale connected on both the device and the phone.
- A local network address needs the phone on the same network. On cellular, the phone can't reach it at all, so connect it to the same Wi-Fi.
- On an iPhone, a local network address also needs Local Network on for MaxHQ. When it's off, the page says so above the checks. Tap Open Settings and turn on Local Network.
- Phones keep the addresses a device listed in the last 30 days, so a phone still has the tailnet address of a device that dropped it while Tailscale was off there. Remembered addresses, on the device's Network access card, sets how long and how many.

When the device answers but nothing listens there, the row says to check that Network access is on in the device's settings, and that maxd runs on it. The row keeps saying what to check while the next try runs.

Other things to try:

- Not signed in, next to the phone in Settings on your computer, under Phones, means the phone hasn't signed in over the network there yet. Click New code, then open MaxHQ on the phone within 10 minutes.
- A phone that reaches a device over SSH dials the address your computer uses. Set another in Address for the phone, in the device's Connection card, under Advanced on its Overview tab. See [Phones](phones.md).
- A banner that says a device "needs a newer app" means the phone app is too old for that device's maxd. Update the phone app. See [Updates](updates.md).

## Read the reconnect banner
<!-- id: troubleshooting/banner -->

A banner at the top says when MaxHQ lost a device. It reconnects on its own, and what you see until then is what the device last sent. On the phone it shows once no device has answered for three seconds, as the phone reconnects each time you open MaxHQ.

- "You are offline": your computer has no network. MaxHQ reconnects once you're back.
- "Reconnecting to" a device: the link dropped and MaxHQ is setting it up again.
- "Can't reach" a device, or your devices: MaxHQ keeps trying in the background.

The banner also says when the device last answered. Open the device's page to see which check fails.

## Let a new app connect to a device
<!-- id: troubleshooting/waiting-approval -->

"Waiting for approval on devbox" means devbox doesn't know this app's key yet. Allow it from MaxHQ on a computer that already connects to devbox.

1. On that computer, open MaxHQ. The sidebar lists each program asking to get in, such as "Let this program control devbox?". Click it to open the device's page.
2. Read the card: what the device knows about the program, such as how it reached maxd and its key.
3. Click Trust its key. As the card says, "A yes adds the key to App keys in devbox's settings, until you remove it." Don't allow, the first button, keeps it out.
4. Back on the new computer, the device connects by itself.

- The card shows once a program has waited 10 seconds without proving a key the device trusts. One nobody answers in 10 minutes counts as Don't allow.
- A program with no app key gets Allow until it disconnects instead. Then nothing is kept, and it asks again next time.
- A Mac with no MaxHQ app connected shows the card as a macOS alert from maxd, with Don't allow as its default button. Windows and Linux have no such alert, so the card shows only in a connected app.
- On Windows and Linux, and on a Mac whose maxd isn't signed, maxd doesn't check a program's signature. The Signature row says so, and a device that trusts no key yet trusts the first one offered. App keys lists it as First key offered.
- A phone shows the card too, but says "Answer this on the Mac".

## Start maxd on this computer
<!-- id: troubleshooting/mac-maxd -->

Agents on this computer need maxd running. When MaxHQ can't reach it, the computer's page says why and offers Start maxd.

1. Open this computer's page from the Devices view of the sidebar.
2. Read "Can't reach maxd on this Mac" and its reason. Windows says this PC, and Linux this computer.
3. Click Start maxd.

Start maxd won't install maxd from a copy of the app that runs from the wrong place:

- On a Mac, from a disk image or a copy macOS moved aside: "Move MaxHQ to your Applications folder, open it from there, then start maxd again."
- On Windows, from inside a zip in the temp folder: "Install MaxHQ with its setup and open it from the Start menu, then start maxd again."

If maxd was uninstalled, Start maxd puts it back. To make a running maxd start fresh, click Restart maxd on the device's page. Agents keep running in their own processes and pick up once it's back. A reboot of the computer does cut them off, so before one, Wind down for restart asks busy agents to finish the step they're on.

## Stop macOS asking about folders
<!-- id: troubleshooting/folder-prompts -->
<!-- covers: settings/full-disk-access -->

macOS asks before MaxHQ or an agent reads your Desktop, Documents or Downloads folder, a disk under /Volumes, or another app's data. Allow once and it remembers, for each place. To never be asked, give MaxHQ Full Disk Access.

1. Open Settings › Permissions and find the Full Disk Access card.
2. Read what it allows: with it, agents can read anything your account can, including Mail, Messages and browser data.
3. Click Open System Settings and turn on MaxHQ in the list.
4. If System Settings offers to quit and reopen MaxHQ, let it. The card then says On.

- Under This Mac's maxd, the card says whether one switch covers everything. A maxd that runs from outside MaxHQ, such as one you built yourself, needs its own switch: add that file with the + button.
- MaxHQ itself looks inside these places only when you open them, in the folder browser or by typing a path.

## Sign in again
<!-- id: troubleshooting/sign-in-again -->

When a CLI's login runs out, the agent's feed shows an error with a Sign in again button. Click it to run the login on the device that holds it.

1. Click Sign in again on the error in the feed.
2. Finish the login in the window that opens.
3. Send the agent a message to carry on.

You can also sign in from Settings, under Accounts: click Manage on the login's row, such as Claude, Codex, Cursor, OpenRouter, GitHub or GitLab. A login marked Signed out shows Sign in instead.

## Wait out a usage limit
<!-- id: troubleshooting/usage-limit -->
<!-- covers: settings/device/limits -->

An agent at its account's limit shows "Waiting for usage limit reset". Nothing is lost. It continues on its own at the reset, or waits for your message.

- Continue after the limit decides which. Set it per agent from its right-click menu in the sidebar.
- Usage limits, on each device's Agents tab in Settings, sets the default per CLI, for Claude Code and Codex agents.
- Move to another account with room left continues the agent there now. Don't resume stops it from continuing on its own.

The Limit alert in Settings › Notifications tells you when an agent starts waiting (see [Notifications](notifications.md)).

## Wake an agent that's asleep
<!-- id: troubleshooting/asleep -->
<!-- covers: settings/device/idle -->

Asleep means the device stopped the agent's CLI after it sat idle. Your next message starts it again, with nothing lost.

To change how long a CLI may sit idle, open Settings, then Devices, pick the device, and on its Resources tab set Stop idle CLIs after under Idle agents.

Other states on the agent's dot:

- Live: the agent's CLI runs.
- Agent not running: the device answers, but the agent doesn't run. The reason follows.
- Not reachable: MaxHQ can't reach the device. See the device's page.
- Agent state unknown: the device answers, but maxd can't tell yet whether the agent runs.

## Unstick an agent
<!-- id: troubleshooting/stuck-agent -->
<!-- covers: shortcut/stop-the-agent-s-turn -->

When an agent hangs in a turn, stop the turn and send it a message. Press ⌘. (Ctrl+. on Windows and Linux) or click Stop in the composer.

1. Check the feed for a permission or question card first. The agent may be waiting on you.
2. Press ⌘. to stop the turn.
3. Send a message telling it what to do next.

An agent in a container can use so much memory that the container stops answering. When you stop such an agent, it shows as Not accessible until what it runs has ended. MaxHQ waits 10 seconds for the container and then ends the agent from outside it. That can take a few minutes, and lines in the agent's conversation say when MaxHQ starts and when everything has ended. The container keeps running, with its files and other agents.

A card in a session MaxHQ doesn't hold says to answer it in the terminal, since MaxHQ can't answer it. If the agent still won't move, the header's ⋯ menu offers Move to… for another device or account, and Delete agent.

## Fix an MCP server that failed or needs a sign-in
<!-- id: troubleshooting/mcp-servers -->

A Claude Code or Codex agent goes without the tools of an MCP server its CLI can't connect to. MaxHQ says nothing while every server works. The first time one fails or needs a sign-in, a card over the composer names it, says why, and gives the command that helps.

1. For a sign-in, run the command on the card, such as `claude mcp login docs`. Run on its block puts it in the composer, ready to go, or paste it in a terminal in the agent's folder on its device. For an agent in a container, run it in that container.
2. Finish the sign-in in your browser. On another device than the one you're at, the command prints a page's address instead of opening it.
3. Click Restart CLI now on the card, so the CLI connects again. While the agent works it reads Restart CLI after this turn. The conversation goes on where it was, and the agent's next message shows how it went.

- For a failure, Codex's reason is on the card. Claude Code gives none, so the card has the command that does, such as `claude mcp get docs`. Fix what it names, then restart the CLI.
- Dismiss puts the card away for every agent on the same login, new ones too, until the server connects for one of them.
- MCP servers in the agent's More menu says how many are connected, or which one isn't. Click it for the list of all of them, each with its state: Connected, Not connected yet, Needs a sign-in, Failed or Off. It also has the command again after you dismissed the card.
- "This agent can't reach MaxHQ" means MaxHQ's own tools didn't connect. The agent can't start or message other agents, send you files or ask you to do something until you restart its CLI. Dismiss counts for that agent alone.
- On the phone, one line over the message box says it. Tap it for the same list, with commands to copy and Restart CLI now, or tap Dismiss. The list is also in the agent's Details, under MCP servers.
- MaxHQ takes a server's name and state from the CLI, never its settings. A reason is cut short, with addresses and anything that looks like a key taken out.
- Cursor and local ACP agents don't say how their servers do, and neither does a device with an older maxd, so MaxHQ shows nothing for them.

## Fix "needs a newer maxd"
<!-- id: troubleshooting/needs-newer-maxd -->

A feature that says its device's maxd is too old works once that maxd is updated. Update it from the sidebar.

1. Click the update summary at the bottom of the sidebar.
2. Click Update everything.

A device's page also says when its maxd is older than the app, or newer, in which case update the app instead. See [Updates](updates.md).

## Find maxd's log
<!-- id: troubleshooting/logs -->

maxd writes what it does to a log on each device.

- On a Mac it's the file ~/Library/Logs/MaxHQ/maxd.log. When maxd is installed there, it says "maxd runs now and at every login, and logs to" that file.
- On Windows it's `%LOCALAPPDATA%\MaxHQ\data\Logs\maxd.log`. Install says "maxd runs now and each time you sign in, and logs to" that file. Lines from the program that starts maxd begin "maxd launcher:".
- On Linux, maxd logs to the journal. Install says "maxd runs now and whenever your user manager starts. See its log with `journalctl --user -u maxd.service`."

More about the log:

- On a Mac and on Windows, when maxd starts and the file is over 16 MiB, it moves to maxd.log.1, over the one before, and a fresh one starts. On Linux the journal trims itself.
- RUST_LOG sets how much maxd logs when you run `maxd run` yourself, such as RUST_LOG=debug.
- MaxHQ has no log viewer. Open the file in a text editor, or in Console on a Mac.
- The MaxHQ app keeps no log file of its own.
- `maxd service uninstall --delete-data` removes the logs along with maxd's data.
