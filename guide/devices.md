<!--
SPDX-License-Identifier: MIT
Copyright (c) 2026 Max Boksem
-->

# Devices and links

How to add a Linux machine, a Mac, a Windows PC or a WSL distribution to MaxHQ, what maxd does on each device, how devices link to each other, and what each card of a device's settings changes.

## Add a device over SSH

<!-- id: devices/add -->
<!-- covers: view/tour-device view/devices -->

MaxHQ adds a device with your own SSH login, installs maxd there, and then reaches it through a key of its own.

1. Switch the sidebar to Devices and click Add device.
2. Pick a host From your SSH config, or On your tailnet when you use Tailscale. A host that reads Set up already is in MaxHQ. For any other one, type it under Or another host, as user@host the way ssh takes it, and click Next.
3. Under Logins for the host, you can paste a Claude token from claude setup-token. That turns setup-tokens on for the device, and with more than one Claude account you pick which one it is under Claude account. Leave it empty to sign in with claude on the device later.
4. Click Set up and the host's name, such as Set up devbox.
5. If ssh doesn't know the host yet, the dialog shows its host key. Check it matches what ssh-keygen -lf prints on the host, then click Trust this key, or Don't trust. Nothing runs on the host until you trust its key, and no answer in 10 minutes counts as Don't trust.

The dialog then lists each step as it runs: Reading devbox's host key, Checking the system, Copying maxd, Added MaxHQ's key, Connecting to maxd, and Sending the logins you picked when you gave a token.

On a Linux host where maxd would stop when you log out, the dialog says lingering is off and shows sudo loginctl enable-linger with your user name, with Copy command. Run it on the host to keep maxd running.

A Linux host needs an x86_64 or arm64 machine with a systemd user session. A Windows PC needs the OpenSSH Server that comes with Windows. If ssh can't reach it, the dialog says how to turn it on. There maxd goes under `%LOCALAPPDATA%\MaxHQ` and runs as a task that starts when you sign in. For a Mac, see [Add a Mac over SSH](devices.md#add-a-mac-over-ssh).

When it's done, the dialog reads devbox is set up. Click Show devbox to open its page, or Done. Its agents show under Devices, and its settings in Settings, under Devices. If a step fails, the dialog says why, and Try again goes back to Logins for the host so you can start it again. Since the token field empties once setup starts, paste the token again if you gave one.

## Add a Mac over SSH

<!-- id: devices/mac -->
<!-- covers: view/device -->

A Mac you use as a server, such as a Mac mini without a screen, joins MaxHQ the way a Linux machine does. It needs no MaxHQ app.

1. On that Mac, turn on Remote Login under System Settings > General > Sharing.
2. In MaxHQ, switch the sidebar to Devices, click Add device and go on as for any other host.

maxd goes in `~/.local/bin` and starts after you log in at the Mac's screen. If nobody is logged in there, the dialog reads Waiting for maxd to start on, with the Mac's name. Log in, or run the command it shows, within 10 minutes. After that it stops, and Try again picks up where it was.

When the Mac runs the MaxHQ app already, the dialog reads "runs the MaxHQ app, so MaxHQ links to its maxd". It adds no second maxd, and that Mac's app keeps updating its own.

**If you'd rather open a file on that Mac.** MaxHQ installs maxd when you add the Mac, so you don't need to. To install it yourself first, open MaxHQ's download page on the Mac and get `maxd_aarch64.pkg` for Apple silicon or `maxd_x64.pkg` for an Intel Mac. Open it and click through. It installs maxd for you alone, asks for no admin password and starts it, and its last page says how to add the Mac from MaxHQ, which is the two steps above. It opens without an internet connection too. On a Mac that runs the MaxHQ app it adds nothing.

Your app carries the maxd for a Mac with the same kind of CPU as your own. For the other kind, or from Windows or Linux, it fetches the one for its version from the release on GitHub, and sends it only when the release's signature lists it. Later updates come through Update everything, like any other device's.

**When maxd starts.** On the Mac's page, When maxd starts reads After you log in or When the Mac starts.

1. Click Start with the Mac, or Start after a login to go back.
2. Click Copy command, and run it on the Mac: `sudo ~/.local/bin/maxd service start-at boot`, or `login` to go back.

The command runs maxd once as an admin, so sudo asks for a password. MaxHQ never sees it. maxd itself keeps running as you, not as an admin. `~/.local/bin/maxd` is a file in your home folder, which the agents you run there could change, so run the command only on a Mac whose agents you trust.

Before anyone logs in, some things don't work:

- macOS keeps the login keychain locked, where Claude Code and Cursor keep their logins. Turn on [Claude setup-tokens](devices.md#claude-setup-tokens-on-a-device) for the Mac and give it one.
- Nothing can show on the screen, so nobody can answer when macOS asks whether maxd may read a folder such as Documents.
- With FileVault on, nothing starts after a restart until someone unlocks the disk with a password. Since macOS 26 that works over SSH too: sign in with ssh and the password once, wait for it to disconnect you, then connect again. The page says when FileVault is on.

Claude with a setup-token, Codex logins, Simulators, VMs and keeping the Mac awake haven't been tested before a login yet.

To take maxd off the Mac, run the command under Remove on its page there: `~/.local/bin/maxd service uninstall`, with sudo in front when maxd starts with the Mac.

## Add a WSL distribution

<!-- id: devices/wsl -->

On Windows, each WSL 2 distribution can be a device of its own, with maxd running inside it. Add device lists the distros on this PC when the app runs on Windows, and those on each Windows device you added. MaxHQ reaches a distro on this PC through wsl.exe, without SSH, and one on another PC over SSH to that PC, then through wsl.exe.

1. Switch the sidebar to Devices and click Add device.
2. Pick the distro by its name. Beside it reads WSL on this PC, or WSL on and the name of the PC it's on, with "the default distro" for the default one. Docker Desktop's distros aren't listed.
3. Go on as for any other host.

- The distro needs systemd. Without it, setup says it "has no systemd user session, which maxd's service needs", and tells you to add [boot] with systemd=true to /etc/wsl.conf, then run wsl.exe --shutdown in Windows.
- WSL 1 can't run maxd. The dialog says to move the distro to WSL 2 with wsl --set-version.
- When lingering is off, the command to run reads wsl.exe -d, the distro, -u root loginctl enable-linger and your user name.
- The device takes the distro's name. Its page has Copy WSL command instead of Copy SSH command, and its connection checks skip Net.

## What a device's page shows

<!-- id: devices/page -->
<!-- covers: view/device -->

Click a device under Devices to open its page. It reads from the top:

- The header, with how MaxHQ reaches it, Try now, Settings and Copy SSH command. Settings opens the device's settings.
- Where the connection stops: the connection checks.
- Agents here, or Agents last seen here while it's offline, settled ones included.
- Load: CPU over the last hour and the busiest processes.
- Workspaces on the device, with New workspace and Copy to another device….
- Moves into MaxHQ, for older containers MaxHQ didn't make.
- Agent CLIs, Tools and ACP registry: what's installed, with versions and updates. ACP agents comes after them.
- Setup: what the last host check found, with a fix for each item.
- Leases: the test machines agents there hold now.
- Routes, then Device links.
- Identity, then Restart. On a Mac, When maxd starts comes next. The page of the computer the app runs on also has Start maxd and Uninstall maxd here. Every other device's page has Remove device instead.

A section that needs the device says "Connect to" it while it's offline.

To give the device another name, click the pencil beside its name. Right-click it in the sidebar for Try now, Device settings…, Copy SSH command, Rename, Restart maxd and Remove device….

## Find where a connection stops

<!-- id: devices/connection-checks -->
<!-- covers: view/device -->

The connection checks on a device's page, under Where the connection stops, show where the connection stops. Each check runs only if the one above passed. While they all pass, the section is called Connection and says "Connected, all checks passed". Click Show checks to see them.

1. Open the device's page from Devices in the sidebar.
2. Read the checks from the top. Each one reads Passed, Failed or Not run.
3. Fix the first one that failed, then click Try now to run every check again from the top.
4. To try the same connection in a terminal, click Copy SSH command.

The first check, This Mac's network, says whether your computer is online. While a try runs after one that failed, its row says why the last try failed, such as "Last try: auth failed."

A device you reach only through Tailscale needs Tailscale on your computer. The sidebar marks those devices. Add a route under Routes to reach one without it.

Hover the connection dot for how MaxHQ reaches the device, and since when. Encryption there says Post-quantum when the two ends agreed on their keys in a way a quantum computer couldn't undo from a recording, and Standard when they didn't. Standard usually means the device's OpenSSH is too old, so update it there: it takes 9.0 or later, or 9.9 when you connect from a phone or a Windows PC. It can also mean your `~/.ssh/config` sets `KexAlgorithms`, since MaxHQ keeps your order. The line is missing when your computer's ssh can't say, as versions before 8.5 can't, and for the computer the app runs on.

In Settings, a device that doesn't answer says so at the top, with when it last answered, Show device and Try now. Its cards show its last settings, and you can change them once it's back.

## Fix a device's setup

<!-- id: devices/setup -->
<!-- covers: view/device -->

The Setup section of a device's page lists what its last host check found, item by item, with the fix for each.

1. Open the device's page and find Setup. It reads All ok, or how many items need a fix.
2. Click Apply for the fixes maxd can make without root.
3. The part that needs root is one command under Root command. Click Copy command, or Open in Terminal (Open in a terminal off a Mac) and type your sudo password there.
4. Click Check again once it's done.

On NixOS the section gives the change to make to your configuration instead, with Copy change. Host setup doesn't run on Windows, and says "Host setup runs on Linux and macOS, not on Windows".

## Install tools on a device

<!-- id: devices/tools -->
<!-- covers: view/device -->

Agent CLIs and Tools on a device's page list what MaxHQ installs and keeps up to date there.

- Agent CLIs lists Claude, Codex and Cursor with their versions. See [Updates](updates.md) to update one.
- Tools lists the helpers agents use: the GitHub CLI, Node.js, uv, agent-device, Java and the Android SDK. A Windows device adds Git Bash, which runs bash skills there, and gets Node.js, uv, the GitHub CLI and Git Bash through winget. Agents installed from the ACP registry show here too.
- Each row reads its version, or Not installed with Install. Remove takes out one MaxHQ installed and asks first. One you installed yourself reads "You installed it." and has no Remove.
- An install shows how far it got, such as Downloading with its size. One that failed says why, with Try again. One that waits on a license reads Waiting for you to accept its licenses, with Read licenses.
- Tools in a container workspace sit under In and the workspace's name.

A device whose maxd is too old to install tools says so. Update it first.

## Install an agent from the ACP registry

<!-- id: devices/acp-registry -->
<!-- covers: view/device -->

The ACP registry section on a device's page lists the agents the ACP registry offers, under Agents to install. maxd fetches the list at most every five minutes and keeps a copy for when it can't.

1. Open the device's page and find ACP registry.
2. Type in Search the registry to find an agent by name or what it does. Installed ones come first.
3. Each row says how it installs, as a Binary, an npm package or a Python package, with its version. Click Install, or Update when a newer version is out.

When the registry gives no checksum for a binary, MaxHQ asks before it downloads it, with Install anyway. An installed agent becomes an ACP agent on the device and starts like any other. You sign in to it the way it asks.

When maxd can't reach the registry, the section says how old its copy is.

## Test machines and leases on a device

<!-- id: devices/test-hosts -->
<!-- covers: view/device -->

Leases, on a device's page, lists the test machines agents there hold now: an iOS Simulator, an Android emulator, Linux or a macOS VM. It shows on a device whose maxd offers test hosts. An iOS Simulator and a macOS VM need a Mac, Linux needs a Linux device, and an Android emulator runs on either.

- Open shows a lease's machine. End, then End lease, ends it, and its holder loses the machine.
- Only agents on a device lease its test machines, so for an agent elsewhere to test here, start an agent on this device.
- Which kinds the device hosts, and how long its leases last, are on the Test machines tab of its settings. See [Settings](settings.md).

## Change how MaxHQ reaches a device

<!-- id: devices/routes -->
<!-- covers: view/device -->

Routes lists the SSH hosts MaxHQ tries for a device. MaxHQ tries them from the top and marks the one that worked last on this network.

1. Open the device's page and find Routes.
2. Type an SSH host under Add route, as user@host the way ssh takes it, such as devbox.example.com.
3. Use Up and Down to change the order. The top one reads Tried first.
4. Click Remove to drop one. MaxHQ asks first.

Each change applies the next time MaxHQ connects. A route that works on one network, such as a LAN address at home, can sit above a name that works everywhere.

## What maxd is, and restarting it

<!-- id: devices/maxd -->
<!-- covers: view/device -->

maxd is MaxHQ's service on each device. It runs the agents, keeps their history, and serves the app, your phone and the other devices.

- Restart on a device's page has Restart maxd, which restarts it through the device's service manager. It shows Restarting until the device is back.
- Restarting maxd doesn't stop your agents. A reboot of the device does, so before one you plan, pick a Window and click Wind down for restart. Busy agents finish their step and start no long command, then pick up after the reboot.
- The page of the computer the app runs on has Start maxd and Uninstall maxd. maxd runs there as a login item on a Mac, a task that starts when you sign in on Windows, and a systemd user service on Linux. Uninstalling stops every agent on the computer and takes maxd out of what starts when you log in. Tick Also delete MaxHQ's data on this Mac (this PC on Windows, this computer on Linux) to remove that too. Start maxd puts it back.

## Remove a device

<!-- id: devices/remove -->
<!-- covers: view/device -->

Remove device, under Remove after Restart on a device's page, takes a device out of MaxHQ. The computer the app runs on has none.

1. Open the device's page from Devices in the sidebar.
2. Under Remove, click Remove device.
3. Confirm with Remove.

MaxHQ forgets the device and closes its link. Your other devices each take out its key, cut their link to it and stop what it started on them, as soon as MaxHQ reaches them. Nothing on the device itself is deleted. To use it again, add it again.

maxd keeps running on a Mac you set up over SSH. Under Remove device its page shows the command that takes maxd off it. Run that on the Mac before you remove it. It stops every agent there.

## Link devices so agents reach each other

<!-- id: devices/links -->
<!-- covers: view/device -->

Device links let agents on one device start, message and wait on agents on another, even with the app closed. Notes sync over them too.

Each device you add links to the others by itself. To see or change a device's links:

1. Open the device's page and find Device links.
2. Each other device reads Linked, Waiting for the device, Off, or why it can't link yet.
3. Click Remove to turn that pair off, or Allow to turn it back on. A device that waits hears once it's back.

A link opens for a call, over SSH with the device's own key, and closes again when nothing uses it.

## Use MaxHQ without Tailscale

<!-- id: devices/tailscale -->

Tailscale is optional. Every feature works over plain SSH, and Tailscale only adds shortcuts on top.

- Add device lists hosts From your SSH config, and On your tailnet only when there is one.
- Any host ssh can reach works, such as a name from ~/.ssh/config or user@host on your network.
- A phone reaches devices over SSH, or over the network when a device's Network access is on. See [Phones](phones.md).
- Devices grouped under a Tailscale network in the sidebar need Tailscale on your computer to reach them. Add a route without it under Routes to reach them another way.

## New agents: mode and effort

<!-- id: devices/new-agents -->
<!-- covers: settings/device/new-agents -->

Each device's settings are in Settings, under Devices, on a tab for each part. Open them from Settings on the device's page, or pick the device at the top there. The New agents card, on the Agents tab, sets the mode and effort new agents there start with. By default that's Auto on a Mac and Full access on Windows and Linux. A Windows device's card notes that its agents run without a sandbox. See [Permissions](permissions.md).

- Default mode: new agents here start in this mode unless you pick another. Running agents keep theirs. Full access asks first, since new agents there then never ask you anything.
- Claude Code effort and Codex effort: the Effort level new agents start at, on a slider over the levels the device's logins list. Until you pick one, each agent starts at its model's own level.
- Claude Code compacts at and Codex compacts at: where agents here compact their conversation: Model's own, the default, leaves it to the model, which compacts as the window fills, or pick a smaller point from 100k to 500k, or Custom… to type one from 100k to 10M. Every message sends the whole context again, so compacting sooner sends less. An agent's own Compact at, in its menu, wins over this.

A vendor's effort row shows once a login of it on the device lists levels.

## Worktrees: where they go and when they're removed

<!-- id: devices/worktrees -->
<!-- covers: settings/device/worktrees -->

The Worktrees card, on a device's Files tab, is about the git worktrees MaxHQ makes for agents you start with In its own worktree. See [Projects and workspaces](projects.md).

- Folder for worktrees: the folder that holds them all, ~/.maxhq/worktrees by default. Each worktree is in a folder for its project, named after its branch. Type another folder or click Browse…, then Save. Pick one outside your repositories. Worktrees made before stay where they are. Reset to default puts it back.
- Fetch before making a worktree: on by default. A new worktree then starts from the remote's newest commit. Off, it starts from what was fetched last. See [what a worktree starts from](projects.md#give-an-agent-a-git-worktree-of-its-own).
- Remove the worktree when an agent settles: off by default. On, settling an agent removes its worktree, but only when everything in it is committed and pushed and nothing else uses it, such as a terminal or a dev server. MaxHQ keeps it for some days before it's deleted for good, see [Finished work](#finished-work-how-a-device-cleans-up-old-worktrees-branches-and-build-folders). A message to the agent brings it back as it was. After those days the message makes it again from its branch, which stays.

A device whose maxd is too old for these says so on the card. Update it first.

## Finished work: how a device cleans up old worktrees, branches and build folders

<!-- id: devices/clean-up -->
<!-- covers: settings/device/clean-up tool/worktree_done -->

The Finished work card, on a device's Files tab, is about the git worktrees that pile up in the repositories you use there, whoever made them: agents, their CLIs or you. MaxHQ looks at them every six hours and when you open the list, and says which ones are finished.

- Clean up finished worktrees: Automatic and suggest by default. Nothing goes by itself until you've looked at the first list and clicked Turn on… in it. From then on the ones under Finished go by themselves, and MaxHQ suggests the rest. Suggest only removes nothing unless you say so. Off doesn't look.
- Finished after: 3 days by default. Nothing may have changed or used a worktree for that long.
- Suggest clearing build folders after: 14 days by default, for worktrees that aren't finished.
- Keep removed worktrees for: 14 days by default. After that they're deleted for good.
- Tell me from: 10 GB by default. The bell gets one notice a week at most. A disk that runs short of space says so by itself, see below.
- Ready to go: how many worktrees could go and what they take. Show the list… opens them all, by where they stand.
- Removed, and still here: shows when MaxHQ keeps worktrees that were removed, with what they take. Delete now… deletes them for good, to free the disk.

At most five worktrees go by themselves in a day, the ones left alone the longest first. The bell names each the same day, and Bring back in the list undoes it. Only what's under Finished goes this way, and build folders never do. Keep leaves a worktree alone from then on. MaxHQ does the same for one you brought back. Stop keeping, in the list, ends that. One whose agent was deleted without it waits for you too, under Finished, up to you.

A worktree is under Finished when all of this holds: MaxHQ made it and has the record to make it again, or Claude Code made it for a sub-agent that's done, its commits are in the remote's main branch and none it ever had is left on no branch, everything in it is committed, every file git doesn't have is one a package manager or a build makes again or that the main checkout has too, byte for byte, nothing is stashed on its branch, git hasn't locked it, no process or agent works in it, and nothing changed or used it for the days you set. A finished one that fails any of this without losing work, such as one you made yourself or one with a .env of its own, is under Finished, up to you, with the reason. Under Look first are the ones with work that isn't committed or merged, also when another branch on the remote carries their commits on, and the ones MaxHQ can't tell about. It never removes those.

Claude Code makes worktrees for its sub-agents in .claude/worktrees of the repository. MaxHQ takes one for such only by the record that Claude Code keeps beside the sub-agent's transcript, and only when that names exactly this folder. Both the sub-agent and its session have to be quiet for the days you set. When the session goes on after its worktree went, in MaxHQ or in a terminal, MaxHQ puts the worktree back by itself. Until it's back, Claude Code refuses to go on with that sub-agent, so nothing is done in another folder instead. When it can't come back, such as while its disk is away, the bell says why. A worktree that a session itself runs in always waits for you, and so do those of Codex and Cursor, which clean up their own. So does a sub-agent's when you deleted its session in MaxHQ, or when a session of your own was in it.

MaxHQ tells when a worktree was last used by what git wrote about it, by the newest file in it that git doesn't have, such as what a build or a test run leaves, and by each look that finds a process or an agent at work in it. A program that only reads files and that ran between two looks leaves no trace, and neither does an editor that has a file open.

When MaxHQ can't list the worktrees of a repository, the list names it with the reason. With a git older than 2.36 it can't list any, and says so.

When MaxHQ can't check what runs in a worktree or which agents work in it, such as right after a start, the worktree counts as in use and says so. Right before a worktree goes, MaxHQ looks at it again, and it stays when anything changed. No agent and no terminal can start in it while it goes. Its branch stays too.

Removing a worktree deletes nothing at first, whether you did it, or an agent settled or was deleted with its worktree. The whole folder moves out of the way, into MaxHQ's own data folder, with changed and ignored files in it. The bell names the ones that went without you asking, such as with an agent that settled, the same day. Bring back, under Removed lately in the list, puts it back as it was, on its branch. When something else is in its place by then, Put beside it gives it another name. When its branch moved on meanwhile, it comes back at its own commit without a branch, and MaxHQ says so. Files that turned up in it after MaxHQ last looked are named there. When its repository doesn't know it any more, such as one you cloned again, it comes back as a plain folder with its files.

After the days you set the folder is deleted for good. For one that went without you asking they count from the day the bell named it. MaxHQ makes sure of that at two looks, with a day between them in which it ran, so a wrong clock deletes nothing. It doesn't delete anything while the clean-up is off, nor a worktree that its repository doesn't know any more. Only then is its disk space free. When one stays past its days, the list says why. Meanwhile git lists it as a locked worktree in that folder, and the commits that only it had are under refs/maxhq/kept in its repository. Leave them there. A git push --mirror from that repository sends those commits along, so bring the worktree back or delete it first.

MaxHQ can't move a worktree that's on another disk than its data folder, that has a disk mounted or another worktree in it, that has submodules, or, with git 2.54, whose repository's settings name a hook. That one stays where it is, and the list says why. Remove it yourself with git worktree remove. With git 2.54, which can't be told to leave such hooks alone, a hook that the settings name while MaxHQ keeps a worktree of that repository is in the way: take hook.<name>.command out of them before you bring the worktree back or delete it.

Clear build folders… deletes only what a tool makes again where it makes it: node_modules beside a package.json, and the parts of a target folder beside a Cargo.toml that cargo wrote. Other files in there stay, and so do a package that pnpm patch has you edit and a folder with a repository or another disk in it. MaxHQ never does this by itself, and asks you first, since these are gone at once and for good. A package in node_modules that you changed by hand looks like any other, so keep such changes as a patch in the repository.

A Python virtual environment doesn't keep a worktree from being finished, but only what its tools wrote counts: Python itself, the files that each installed package lists, as long as they have the size it gives, and the scripts that turn it on, as long as they set nothing of yours. Any other file in it is named, also one beside the packages. A change that leaves a package's file at the same size goes unseen. A skill that MaxHQ put in the project is named too when it was changed there.

Merged branches lists branches whose every commit is in the remote's main branch and that no worktree has checked out. Delete… removes their names here, not on the remote.

Agents are asked to remove their own worktrees once their work is merged. One that can't says so with worktree_done, and the list shows it. That removes nothing, and no agent can remove a worktree through MaxHQ or change this card.

A device whose maxd is too old for this says so on the card. Update it first.

## When a disk runs short of space

<!-- id: devices/low-disk -->

A full disk stops builds, agents and MaxHQ itself, so each device watches the disk that holds MaxHQ's data and the ones its agents work on, and tells you before that. It says so twice at most:

- Getting low: less than 20 GB is free, or less than 10% of a disk smaller than 200 GB. The next large build or system update may not fit.
- Nearly out: less than 5 GB is free, or less than 3% of a disk smaller than 167 GB. Builds and agents fail soon.

Each shows once in the bell, as a notification and as a push, with the Limit alerts. A disk that's nearly full also stays under Now in the bell, and on the badge, until there's room. Click the row or the notification to open Finished work, which lists the worktrees and build folders that can go. The device's own page says the same with a Show finished work button. On a Mac the number is the one the Finder shows.

The notice goes once a quarter more than the limit is free, such as 25 GB. A disk that fills up again within a day shows in the bell without another alert. For containers, their device watches the storage they share. A device whose maxd is too old for this says nothing.

## Files saved for rewinding: what a device copies, where, and how to delete it

<!-- id: devices/saved-files -->
<!-- covers: settings/device/saved-files -->

Before and after each turn of an agent, MaxHQ copies what changed in the checkout the agent works in, so that taking a conversation back can put its files back too. Edit from here on one of your messages can put them back, see [Agents and the composer](agents-composer.md). The Files saved for rewinding card, on a device's Files tab, is about them.

The copies are in the folder saves in MaxHQ's own data folder on that device, which only your user can open. They never leave the device, nothing sends them to another device or to a vendor, and Time Machine leaves them out. Nothing is written in your repository.

- Save files around each turn: on by default. A message that starts a turn waits for its copy, 2 seconds at most. Off, MaxHQ makes no more copies, and the ones it has stay until they're old.
- What isn't saved: files git ignores, files that look like secrets, such as env files, private keys and credentials, also when git tracks them, files over 32 MB, the insides of submodules, and the files of agents in containers. An agent whose folder isn't in a git checkout has nothing saved.
- Largest checkout: 50,000 files by default. A checkout with more isn't saved until you turn it on in its project's settings. See [Projects and workspaces](projects.md).
- Keep them for: 30 days by default. They also go when you delete the agent.
- Use at most: 2 GB by default, for all agents on the device together. Past it the oldest go first.
- Saved now: what the copies take and how many agents have some. Delete everything saved asks first, then deletes all of them on that device. Your own files and your agents aren't touched, and the next turns are saved again unless you turn that off.

A repository whose own git settings include another file, name another work tree, or fetch files from a remote as needed is saved only once you've agreed to those settings, which showing the agent's changes asks for.

A device whose maxd is too old for this says so on the card. Update it first.

## Files in conversations: how long a device keeps them

<!-- id: devices/attachments -->
<!-- covers: settings/device/attachments -->

The files you attach, and the pictures and visuals an agent shows, are copies in the folder attachments in MaxHQ's own data folder on the agent's device. The Files in conversations card, on a device's Files tab, sets how long they stay there once you're done with the agent.

- Keep them for: 90 days by default, or 1 to 3,650 days with Custom…. Forever keeps them until you delete the agent, which always deletes its files.
- An agent in your sidebar keeps its files, however old. The time counts for an agent that has been settled for a day, and for a terminal session that's gone, from when the last file was added.
- All of an agent's files go together. They stay while a message still waits to go to the agent, while a fork of it is in your sidebar, and while a task or a note names one of them.
- MaxHQ looks once a day, so a change here takes effect within a day.
- Files that go are only set aside at first, and deleted two weeks later or more. Until then they come back within a day when you choose a longer time, when the agent is back in your sidebar or gets a new file, or when the device's clock turns out to have been wrong.
- The conversation itself stays. A file that went says MaxHQ no longer keeps it. A message you wrote but never sent can't be sent with such a file, so attach it again.
- Pictures an agent's tools gave back come back from the CLI's own history when you open the conversation, where the CLI still has one MaxHQ can read.

Files in a container workspace are the container's own and go with it. A device whose maxd is too old for this keeps every file and says so on the card.

## Other agents: reading without a permission

<!-- id: devices/other-agents -->
<!-- covers: settings/other-agents -->

The Other agents card, under Permissions in Settings, sets whether agents on each device may read other agents without asking you first. It has a row for each device. Reading is on by default.

With Agents can read other agents on, any agent on the device can list your agents, read their conversations and wait for them, without a permission. It can also list where agents start, pull requests, test hosts and notes, and read notes. A conversation may hold code, paths and command output, so turn it off when that matters.

- Off: agents read only the agents you attach or quote. The rest needs Allow to run agents. See [Permissions](permissions.md).
- Starting, messaging or stopping agents always needs your permission.
- An agent in a container still asks before it reads outside the container.
- An agent on a linked device that reads here follows this device's switch.

When an agent needs access it doesn't have, further down the card with its own row for each device, sets what happens when an agent wants a test device, a new agent or an agent its access doesn't cover. Ask me, the default, shows a card in its feed for you to answer. Refuse refuses the call without asking. See [Permissions](permissions.md).

A device whose maxd is too old for the switch says so on its row. Update it first.

## Settling: when idle agents settle by themselves

<!-- id: devices/inbox -->
<!-- covers: settings/device/settling -->

The Settling card, on a device's Agents tab, sets when idle agents on the device settle by themselves. They settle after 5 days by default.

- Auto-settle after: agents with no activity for this many days settle on their own, and any new activity brings them back. 0 never settles them.
  - An agent that failed settles too, once you've left it alone that long.
  - An agent that needs your input, still works, has a message waiting, has an open pull request or is pinned stays.
  - Changes that aren't committed or pushed keep an agent in view. In a folder several agents worked in, they keep only the last one there. A folder that's gone, or that isn't in a git repository, keeps none.
- Background commands it didn't mark: what a command an agent leaves running in the background counts as when the agent didn't say it waits on it. Left running, the default, shows the agent as Done · serving when its turn ends. Waiting gives it no Done until the commands end, so a dev server it forgot to mark keeps it Waiting. A device whose maxd is too old for this says so on the row. Update it first.

A project can set its own Auto-settle after for its agents on the device, in the project's settings. See [Projects and workspaces](projects.md).

## Alerts: what stays quiet on a device

<!-- id: devices/alerts -->
<!-- covers: settings/device/alerts -->

The Alerts card, under Advanced on a device's Agents tab, sets how long what repeats or stands still says nothing.

- Repeated alerts: Skip an alert that repeats within sets how long an alert about one of the device's agents stays quiet when it says just what that agent's last alert said, on your Mac and on your phones. It's 10 minutes by default, with Off to show every one and Custom… for a time of your own, and Reset to default puts it back. A prompt that waits on you always alerts. A device whose maxd is too old for this says so on the row. Update it first.
- Workflow runs: Show a run as quiet after sets how long a workflow run that may go on without its agents, such as one a script moves, can go without a change before it shows No updates since its last change instead of running. It's 1 hour by default, with Never and Custom… for a time of your own, and Reset to default puts it back. A run whose agents stopped shows as Stopped at once either way. A device whose maxd is too old for this says so on the row. Update it first.

## Sessions outside MaxHQ: the ChatGPT app's project chats

<!-- id: devices/outside-sessions -->
<!-- covers: settings/device/outside-sessions -->

The Sessions outside MaxHQ card, on the Agents tab of a Mac or a Windows PC, has Show project chats from the ChatGPT app: whether the chats in your projects in the ChatGPT desktop app show here too. It's on by default. A chat shows while the app has it open, and stays as a stopped session after that. Chats outside a project never show. Turning it off takes the running ones away at once. A device whose maxd is too old for this says so on the row. Update it first.

## Replies: tell agents what you can click

<!-- id: devices/replies -->
<!-- covers: settings/device/new-agents -->

Replies, in the New agents card, sets whether agents on the device read a short text about what MaxHQ does with a reply. It's on by default.

- Tell new agents what you can click: the text asks an agent to put a command for you to run in its own block, so it has a Run menu, to name a file with its line, so a click opens it there, and to show data as a visual. It adds about 100 tokens to each conversation.
- A change counts for new agents. Claude Code and Codex agents that already started keep the text they started with until their conversation compacts. A Cursor agent takes the change when its CLI next starts.
- A Cursor agent in a container doesn't get the text, since it has no MaxHQ tools there. The dispatcher doesn't get it either.

Models follow it to different degrees, so a reply may still name a command in a sentence. A device whose maxd is too old for this says so on the row. Update it first.

## Usage limits: continue after the limit, or snooze

<!-- id: devices/limits -->
<!-- covers: settings/device/limits -->

The Usage limits card, on a device's Agents tab, decides what agents stopped by a usage limit do. All of it is off by default.

- Claude Code agents continue: an agent a limit stops mid-turn gets a message to carry on once the limit resets.
- Codex agents continue: the same for Codex.
- Snooze at the limit: agents that stop at a usage limit snooze until the limit resets, then come back to your inbox.

The first two let agents continue after the limit. To change it for one agent, use its menu in the sidebar. Cursor agents always wait for you, since Cursor doesn't say when a limit resets.

## Banked resets: a notice before one expires

<!-- id: devices/reset-notice -->
<!-- covers: settings/device/resets -->

Banked resets, under Advanced on a device's Agents tab, sets when the device tells you that a banked Codex reset, or a Claude reset you noted, of one of its accounts is about to expire. Notice before one expires picks Off, 1 hour, 1 day or 3 days before. It's 1 day by default.

The device's maxd sends the notice, so it comes while the app is closed: a row in the bell, a notification on the computer and a push to the phones that take usage limit pushes. Each reset gets one notice, even after a restart. The bell row opens Accounts in Settings, and the push opens Usage on the phone. To spend a reset, see [Getting started](getting-started.md).

## Placement: where unplaced agents run

<!-- id: devices/placement -->
<!-- covers: settings/device/placement -->

Placement, under Advanced on a device's Agents tab, weighs a device when MaxHQ picks where a new agent runs. It's Normal by default.

- New agents you don't place: Prefer or Normal, the only two choices.
- Prefer makes this device count twice in the pick. Normal counts it once.

MaxHQ picks a device only when you don't pick one, the project's default workspace isn't on a ready device, and more than one connected device has a login for the agent's vendor. It weighs each device by its CPU cores, how idle they are and how much memory is free, times its Placement. It skips a device at 95% CPU or more, one with 5% or less memory free, and one whose last reading is more than 15 seconds old.

Set Prefer on a strong server so agents land there first, and leave a laptop on Normal.

## Agents that move here: the room they need

<!-- id: devices/move-room -->
<!-- covers: settings/device/placement settings/device/checkouts -->

Agents that move here, in the Placement card, sets how much room the device wants left before an agent moves to it. Below one of these the move's card warns, which you may pass, and an agent you let move without asking asks first.

- Memory for a moved agent: At least 2 GB free by default.
- Disk for a moved agent: At least 5 GB free by default, on the disk of the folder it goes to.
- CPU for a moved agent: At most 90% busy by default.
- Work a moved agent brings: At most 1 GB by default, of its commits that aren't pushed and its changes. More than that stays on the device the agent leaves. As much as fits takes up to 2 GB.

Off skips that check. A device whose maxd is older checks none of it, and the card says so.

Folder for new checkouts, in the New checkouts card on the device's Files tab, is where a move makes a checkout when the agent's project isn't on the device. Empty, it's the folder most of the device's checkouts are in, or your home folder when it has none. Type another and click Save, or click Reset to default. See [When its project isn't on that device](permissions.md#when-its-project-isnt-on-that-device).

## Idle agents and memory

<!-- id: devices/idle-memory -->
<!-- covers: settings/device/idle settings/device/history -->

The Resources tab of a device keeps agents from holding memory they don't use.

- Idle agents, Stop idle CLIs after: maxd stops the CLI of an agent idle this long to free its memory. The agent stays as it is and starts again with your next message. Pick Never, 15 or 30 minutes, or 1, 2, 4 or 8 hours. It's 1 hour by default.
- An agent you're watching doesn't count as idle: one in a pane of the MaxHQ window you're using, or in front on a phone with the app open. A pane in a hidden window or one you've left for another app, or a phone in the background, doesn't keep the CLI running. Its conversation stays open.
- History, under Advanced, Recent items kept in memory per agent: maxd keeps this many of each agent's newest items in memory, and the rest on disk until you scroll back. It's 256 by default.
- History kept per agent: past this size, an agent's oldest items leave its timeline on this device. They stay in the agent's own history. It's 256 MB by default.

## Memory mode and agent caps

<!-- id: devices/memory-mode -->
<!-- covers: settings/device/agent-memory -->

The Memory card, on a device's Resources tab, sets what maxd does when the device runs short of memory. No setting stops a turn that's running.

- Memory mode, Gentle by default:
    - Off: MaxHQ leaves memory to the system. Idle agents still stop after the Idle agents time.
    - Gentle: when the system warns, maxd stops idle agents' CLIs after 10 minutes and restarts big CLIs between turns.
    - Firm: starts at the first warning, and new turns also wait in a fair line until memory frees up. A message that waits shows Start now, which sends it anyway.
- Also cap agents at: maxd takes the same steps once all its agents together use more than this, even when the device has room. It's No cap by default.
- Also cap agents' CPU at, on a Linux device: all agents share at most this many cores. The row says so when maxd's service can't hold them to it.

Under the settings, a bar shows how much of the device's memory agents use, with the agents that use the most. Each agent's menu has its own Memory limit (Auto, 2, 4 or 8 GB, or No limit), Keep loaded and Full speed.

## When an agent's process runs away

<!-- id: devices/runaway -->
<!-- covers: settings/device/agent-memory -->

maxd watches the processes each agent starts. When one runs away, a card above the agent's composer names it and asks what to do. Nothing stops on its own.

- A process runs away when it grows big while memory is short, keeps more than 4 cores busy for minutes, or stays busy after the agent's turn ended. The card says which, such as "Release notes left vite running".
- Stop asks first, then gives the process 5 seconds to quit before it's ended. The agent and its conversation keep going, but what the process did for it stops too, such as a build, a test run or a dev server.
- Let it run stops the warning for as long as that process runs.
- Each runaway also gets a row under Now in the bell, counts on the badge, and pushes once to your phones under Limit. Clearing the row clears it on every device, and a new runaway shows again. The card stays until you pick Stop or Let it run.
- On the phone, Stop and Let it run need Let this phone do everything.

An agent's row in the sidebar shows a usage chip once it keeps more than one core busy for a minute, such as 180% CPU. Otherwise the chip shows its memory once that passes 1 GB or keeps growing, with an arrow while it grows. Point at the chip for both readings. Most rows show none.

The agent's menu in the sidebar, or **Memory and CPU** under More in its header, shows what it uses now, split into its CLI and the tools it started, and lists its busiest processes, each with Stop. Then come Full speed, Memory limit, Compact at, Keep loaded and Restart CLI now, which restarts the CLI on the same session between turns. While the agent works it reads Restart CLI after this turn, and waits for the turn to end.

## Terminals: shell integration

<!-- id: devices/terminals -->
<!-- covers: settings/device/terminals -->

The Terminals card, on a device's Resources tab, turns shell integration on or off for the device. It's on by default.

With Shell integration on, MaxHQ adds hooks to zsh, bash and fish so it can tell commands apart. That gives each command its mark in the terminal, and ! commands need it to share one shell. Off starts shells exactly as your startup files say, and each ! command runs in a fresh shell. A change applies to terminals opened after it. See [Terminals and ! commands](terminals.md).

On a Windows device the hooks go into Git Bash and PowerShell, and Shell for terminals picks the shell that ! commands and new terminals start. Automatic takes Git Bash when Git for Windows is installed, else PowerShell 7, else Windows PowerShell 5.1, which comes with Windows. A shell you pick that isn't installed falls back to that order. The row shows once the device's maxd keeps the choice.

## Claude setup-tokens on a device

<!-- id: devices/setup-tokens -->
<!-- covers: settings/device/setup-tokens -->

The Claude setup-tokens card, under Advanced on a device's Agents tab, lets a device keep a Claude setup-token for its agents. It's off by default, and meant for personal use.

- Take setup-tokens: the device stores the setup-token you send it and gives it to Claude Code agents when they start. Turning it on asks first.
- Without it, sign in with claude on the device itself.

Send the token from Claude in workspaces, which Manage on the Claude row under Accounts opens, or paste one as the Claude token when you add the device. MaxHQ keeps no copy. See [Settings](settings.md).

## Sleep: keep a computer awake

<!-- id: devices/sleep -->
<!-- covers: settings/device/sleep -->

The Sleep card, on a device's Resources tab, decides when maxd keeps the computer awake. A sleeping computer stops maxd, so your phone, webhooks and scheduled tasks can't reach it. A Windows or Linux device shows the card once its maxd is new enough.

Keep this Mac awake, which reads Keep this PC awake on Windows and Keep this computer awake on Linux:

- On the charger, the default: awake whenever it's plugged in. On battery, only while an agent works. A computer with no battery counts as plugged in.
- Always: awake whenever maxd runs, on battery too.
- While agents work: awake only while an agent on the computer works.
- Off.

maxd asks the system to stay awake the way each one offers: a power assertion on a Mac, a power request on Windows, which `powercfg /requests` lists, and a systemd-inhibit lock on Linux. The display still turns off, and closing the lid still sleeps the computer.

## Cursor usage on a device

<!-- id: devices/cursor -->
<!-- covers: settings/cursor-usage -->

The Cursor usage card, under Accounts in Settings, lets one device read the Cursor account's usage for MaxHQ's usage bars. It's off by default, and one device covers the whole account.

1. Open Settings, Accounts, and find Cursor usage.
2. Turn on Enable Cursor usage next to the device.
3. On a Mac, macOS asks once to let maxd read the Cursor CLI's saved login from the Keychain. Allow it. On Windows maxd reads it from `%APPDATA%\Cursor\auth.json`, and on Linux from ~/.config/cursor/auth.json, without asking.

maxd then asks Cursor for this month's usage through an endpoint Cursor doesn't document, so it may stop working.

## New workspaces: network and storage pool

<!-- id: devices/workspaces -->
<!-- covers: settings/device/workspaces -->

The New workspaces card is on the Resources tab of a device with Incus. It sets what Incus gives each container MaxHQ makes there.

- Network: the Incus network new workspaces join. Pick one with a guard that keeps containers off your network.
- Storage pool: the Incus storage pool new workspaces live on.

Workspaces already made keep theirs. See [Projects and workspaces](projects.md) to make one.

## Skill library: which device holds it

<!-- id: devices/library -->
<!-- covers: settings/device/library -->

The Skill library card, on a device's Overview tab, shows which device holds the skill library. One device holds it at a time.

1. In Settings, under Devices, pick the device that should hold it.
2. Turn on Holds the skill library.

That moves the library and its sources from the device that held it to this one. To move it again, turn it on for another device.

## Network access for phones

<!-- id: devices/network -->
<!-- covers: settings/device/network settings/device/remembered-addresses -->

The Network access card, on a device's Network tab, lets phones on the same network or tailnet reach the device directly while it's on. It's off by default, and phones use SSH without it.

- Network access: the switch.
- Port: the port phones reach the device on. It's 7466 by default.
- Addresses for phones: the addresses the device gives phones to dial.
- Remembered addresses, a card of its own under Advanced: phones also keep an address the device stopped listing, after the ones it lists now, so a tailnet address still works after it drops off the list for a while. Keep old addresses for sets how long, 30 days by default, up to 365, or Off to keep only the addresses it lists now. Keep at most sets how many, eight by default, up to 32. Each has Custom… for a value of your own, and Reset to default puts both back. A device whose maxd is too old for them keeps the defaults.
- Each signed-in phone has Revoke. The phone has to pair again to reach it.
- On this computer, while Network access is on and Tailscale is installed but not connected, the card warns, such as "Tailscale is off on this Mac", and says phones can't reach it over the tailnet until Tailscale is connected. Nothing shows when Tailscale isn't installed.

See [Phones](phones.md).

## App keys

<!-- id: devices/app-keys -->
<!-- covers: settings/app-keys -->

The App keys card, under Permissions in Settings, lists for each device the apps that may do everything there, one row per key.

- Remove on a key's row makes the device stop trusting it.
- This Mac's app key shows the key the app on your computer signs with. It reads This PC's app key on Windows and This computer's app key on Linux.
- Make a new app key moves every device to a new key for your computer. It asks first.

A Mac keeps the key in the Keychain, Windows in Credential Manager, and Linux in the system keyring. When no keyring answers, MaxHQ asks "Where should MaxHQ keep its app key?": Keep it in a file, or Not now, which keeps it only until MaxHQ quits. On Windows and Linux the card's Where the key is kept row moves it between the keyring and the file.

## Run ACP agents on a device

<!-- id: devices/acp-agents -->
<!-- covers: view/device -->

ACP agents are agent programs that speak the Agent Client Protocol. Set one up on a device's page to start it like any other agent there.

1. Open the device's page, find ACP agents and click Add agent.
2. Give it a Name, and a Program: a name on PATH, or a full path.
3. Add Arguments one per row. They're passed as typed, with no shell in between.
4. Add Variables with a name and a value. A saved value shows only as set, with Replace and Remove.
5. Turn on Also run in containers to let it run in the device's workspace containers too. The program must be installed in each one, and you sign in to it there.
6. Click Save. MaxHQ starts it once to check it.

Each row has Edit, Remove and Copy command.
