<!--
SPDX-License-Identifier: MIT
Copyright (c) 2026 Max Boksem
-->

# Phones

How to pair an iPhone or an Android phone with your devices, what the phone app does, how it reaches your devices, and how pushes reach the phone.

## Pair a phone

<!-- id: phones/pair -->
<!-- covers: view/tour-phone settings/phones -->

Pair a phone from Settings in MaxHQ on your computer, with a code you scan in MaxHQ on the phone. The code works once, for 10 minutes. A Mac, a Windows PC and a Linux computer pair the same way, and so do an iPhone and an Android phone.

1. On your computer, open Settings, then Phones.
2. Under Add phone, tick the Devices the phone can reach.
3. With more than one ticked, pick the one to Pair through.
4. Click Show the code. The Pairing code shows.
5. On the phone, open MaxHQ, type This phone's name and choose Scan the code. Without the camera, use Or paste the code, then Pair.

The phone then lists the devices it can reach. If the code ran out, the phone says "That pairing is over. Start again on the Mac." Through a Windows PC it says the PC there, and through a Linux computer the computer. Click Show a new code. A new code doesn't cancel the one before, which still works until its 10 minutes end. A device lets at most four pairings wait at once; past that it says to try again in a few minutes.

## What the phone app does

<!-- id: phones/app -->

The phone app shows the same agents as the desktop app, so you can follow and answer them away from your desk. The iPhone app comes through TestFlight, by invitation for now. The Android app runs on Android 7.0 or later, but no release carries it yet, so you build it from source, as Android app in MaxHQ's README says.

The app opens on Agents, the inbox, with the agents that need you first, then each project. Its header has Usage, Devices, More and Settings. More holds New agent, Pull requests, Scheduled tasks and Select. Pull requests reads Merge requests when every project with a list is on a GitLab, and Pull and merge requests when they're mixed.

- Search agents and conversations, above the agents, finds an agent by name and what was said in every conversation. See below.
- Tap an agent to read its conversation, answer its prompts and send messages. From there, open Details, Changes, Sub-agents, Ports and processes, or Move to… for another device. Details also lists its MCP servers. See [Troubleshooting](troubleshooting.md) for one that failed or needs a sign-in. A session you started in a terminal shows its prompts here too, but you answer them in that terminal.
- Commands, in an agent's More sheet, runs the ones its project keeps on that device, such as Dev or Test, and has Stop and Run again for one that runs. A command's card in the conversation shows what it prints. The list is kept in the project's settings on your computer. See [Projects and workspaces](projects.md).
- The composer takes the same pills as on your computer, `@`, `#` and `$`, and `/` at the start of a message lists the agent's commands. See [Agents and the composer](agents-composer.md).
- Right after you open the app, it's still connecting. An answer or a message you send then waits up to 20 seconds for the device, and the card or the composer says Sends once, with the device's name, is connected. When the request changed meanwhile, nothing is sent and the card says so.
- You can lock the phone or switch apps right after you send. A message with photos or files gets about 25 seconds more to go. When it didn't make it, a notification says so, and so does MaxHQ when you open it. The message is still in the composer, so send it again.
- Notes opens a project's notes, to read and write. See [Notes](notes.md).
- A project's menu has New agent, Notes, New note, Pull requests, Workflows, Scheduled tasks, Skills, Copy to another device…, Hide project and Project settings…. For a project on GitLab, Pull requests reads Merge requests.
- Devices lists each device. Tap one for its page, with its workspaces, New workspace, test machine leases and licenses to accept.
- Usage shows your plans' limits and any banked Codex resets, with when the next one expires. Only the desktop app can use one. A Claude plan shows the resets you noted on the desktop, and **Use a reset…** opens Claude's Usage page.
- Settings opens with Activity, a year of agent turns as a grid of days. Then come This phone, Paired Macs, About, App, Logins, Projects, Device settings and Devices. Where the phone's labels say Mac, they read PC once you pair Windows PCs, and computer for Linux, for a mix, or on Android before the first pairing, so Paired Macs reads Paired PCs or Paired computers.
- About shows the app's version and the newest build, with the update button. See [Updates](updates.md).
- App has Agent list, Composer, Above the conversation, In the conversation, Notifications, Prompts, Approvals, Dispatcher, Agent tools, Memory and Skills, which opens the skill library. Logins has Claude in workspaces, Codex in workspaces, Cursor in workspaces, GitHub App, GitLab, Phone pushes and Android pushes. OpenRouter isn't on the phone.
- Settings, App, Memory, Unload hidden conversations after: how long a screen you left keeps its agent's conversation loaded in the phone's memory, from 2 minutes to 1 hour, or Never. It's 10 minutes by default. It loads again when you go back.

What you pick or type on a prompt's card stays until you send it, also when you leave the screen or close the app, except what you type for a password or another secret. A scheduled task you haven't saved waits too, until you close the app: open Scheduled tasks and New task again, or tap Clear to start over. A card that just moved up into another's place takes no taps for half a second, so a second tap can't answer a request you haven't read.

When a screen runs into a problem, it says what went wrong, with Go back, Try again and Copy the details. Your agents and the other screens carry on.

The phone reaches each device through maxd, the same service the desktop app uses. Some of these need Let this phone do everything; see below.

## Send photos, videos and files from the phone

<!-- id: phones/attach -->

Show an agent what you see, such as a screen recording of a bug. The agent gets each file at a path on its own device, so it can open it with its tools.

1. In an agent's conversation, tap the paper clip, **Attach**.
2. Choose one:
   - **Photos and videos** opens the phone's library. Pick as many as you like.
   - **Take photo** opens the camera. It takes photos only. To send a video, record it with the phone's Camera app and pick it from the library.
   - **Choose file** opens the phone's files, for any kind of file.
3. Write your message and send it.

- Each file shows above the text while it uploads, a video with a picture from it, its length and its size. The X takes one out, also while it uploads. A message you send early goes once its files are ready.
- A file that's only in iCloud downloads to the phone first. The composer says **Getting it ready** meanwhile, and the X beside it stops waiting.
- A video goes as it was recorded. A HEIC photo goes as a JPEG, which every agent can read.
- One message carries up to 2 GB. A device with a very old maxd takes files up to 8 MB from the phone. If a file is refused for that, update maxd on that device.
- In the conversation, tap a video to play it. One over about 270 MB waits for **Show anyway**.

## Search every conversation on the phone

<!-- id: phones/search -->

Search agents and conversations is the field in Agents, above the pinned agents and the projects. What you type narrows the list to the agents with those words in their title, branch, project or device.

With three letters or more, Conversations shows under the list a moment later, with the messages that hold your words, yours and the agents'. Each has its agent, project, device and branch, how long ago it was, and the passage with the words marked. It shows the first eight.

- Type words in any order, or put a phrase in quotes.
- Tap a message to open its agent there. The message is marked for a few seconds.
- Agents you settled are searched too.
- Every connected device searches its own agents. Lines under the messages name the devices that couldn't answer, and say when one still reads conversations or leaves some out.

Searching doesn't need Let this phone do everything. The command palette does the same on your computer, see [Getting started](getting-started.md).

## See what an agent changed on the phone
<!-- id: phones/changes -->

Changes shows the files that changed in an agent's git checkout, each with its diff. Open it from the agent's More, or from its Details. Both show how many files changed.

The top names the branch, what it's compared with, where it stands against the remote branch it follows, and how many files and lines changed.

- Not committed shows what isn't in a commit yet, new files included.
- Branch shows everything the branch adds to the one it left. Tap Compare with under it to pick another branch.
- Tap a file for its diff. The phone reads a diff only when you open its file. The code scrolls sideways.
- The bar under a diff says which file you're at, such as 2 of 5, and its arrows open the one before or after it. Tick Viewed once you've read a file. The list then ticks it too, and the top counts how many you've viewed. A file that changes after that loses its tick. The ticks stay on this phone, through a restart too.

The list is read when you open it and when the agent's turn ends. Pull it down to read it now.

To comment on lines for the agent:

1. In a file's diff, hold a line.
2. Type what you want and tap Comment. The line gets a tint. Tap it to change the comment.
3. Tap Add to message at the bottom. The comments go after what you already typed in the agent's composer, each with its file, its line and your words. Nothing is sent until you send the message.

Tap the number of comments at the bottom to read, Edit or Remove them. They stay on the phone, through a restart too, until you add or remove them, and so does one you're still writing. One whose lines changed since says so. An agent that runs in a terminal takes no messages from MaxHQ, so it has no Add to message.

A repository's own git settings can name programs git runs to show changes, and an agent can write those settings. The phone then lists them and waits. Tap Show the changes only if you know them. That needs Let this phone do everything for the device. Without it the button is grayed out, and you can agree in MaxHQ on your computer and see the changes there. A yes counts only in the app you gave it in.

On a device whose maxd is too old, Changes says it needs a newer one. See [Agents and the composer](agents-composer.md) for the same on your computer.

## Commit, push and open a PR on the phone
<!-- id: phones/commit -->

The button at the bottom of Changes is the next step for the agent's work: Commit, then Push, then Open PR, or Open MR on GitLab. Tap the three dots beside it for the steps after it. While comments wait to go in a message, Add to message has the blue button under it.

To commit:

1. Tap Commit and type the Commit message. It stays on the phone until you commit, through a restart too.
2. Untick the files you want to leave out. The tick at the top takes all of them or none. A file in conflict can't be ticked until you resolve it.
3. Tap Commit, or Commit and push to push too once the commit worked. The push starts from the phone, so keep MaxHQ open until it says Committed and pushed.

The bar shows the command as it runs, and what it printed if it fails. Your message and ticks stay then. When the agent switched to another branch since the phone showed its changes, nothing is committed or pushed, and the bar says so. Stop ends it. When the command asks something, such as a passphrase, the phone can't answer it yet: answer in the agent's conversation in MaxHQ on your computer, or stop it.

Push goes where it does on your computer and never forces. When the remote has commits yours doesn't, it says so instead. A push to a branch others start from, such as main, asks first.

To open a pull or merge request, tap Open PR, pick the branch it goes into, check the title and the description, turn on Draft if it isn't ready, and tap Open PR. With commits still to push the button reads Push and open PR and does both. It opens under your name, and its chip then shows in the bar.

Commit and Push run commands on the device, so they need Let this phone do everything for it. Without it they're grayed out, and you can still open a request for a branch that's pushed. An agent that runs in a terminal or in a container can't commit this way. Commit in that terminal. In a container, Ask the agent to commit puts that in your message.

## Give an agent a git worktree on the phone

<!-- id: phones/worktrees -->

An agent in a git worktree of its own works in another folder of the same repository, on its own branch, so two agents don't trip over each other's changes. See [Projects and workspaces](projects.md) for what a worktree gets and what happens to it.

1. On Agents, tap More, then New agent, and pick a place in a git checkout.
2. Turn on In its own worktree. It's grayed out while the device's maxd is too old.
3. Type a Branch and what it Starts from, or leave them empty: MaxHQ then names a new branch and starts it from the branch the checkout left. Names that match show under each field. Tap one to fill it in.
4. Tap Start agent.

When the repository's own git settings name programs that git would run, the phone asks first with "Making the worktree can run programs" and lists those settings. Tap Start anyway only if you know them. That yes stays on this phone, apart from the one for showing changes.

- While the project's setup command runs, a line above the composer names it and the agent waits. Start now lets it go ahead, and Show output goes to the command in the conversation. When the command failed, the agent started anyway, and Dismiss hides the line.
- Details marks the folder of an agent in a worktree and names the checkout it was made from.
- When you delete such an agent, tick Delete its worktree too to take the worktree along. It goes only when everything in it is committed and pushed and nothing else uses it. When it can't go, a note in Agents says why and has its folder to copy.
- The Worktrees card in a device's settings has where worktrees go, whether MaxHQ fetches before it makes one, and whether settling an agent removes its own. A project's settings have Worktrees on and the device's name, with the ignored files that come along, whether an agent that moves takes them, and the setup command.

Starting an agent, Start now and those two cards need Let this phone do everything. Deleting an agent with its worktree doesn't.

## Fork an agent on the phone
<!-- id: phones/fork -->

A fork is a new agent with the conversation up to a reply you pick, in the same folder.

1. Tap the three dots under the last reply of a turn that ended, next to Copy.
2. Tap Fork from here. Forking shows under the reply while the conversation copies, for up to a minute with a long one.
3. The fork opens, ready to type in. If you went to another screen by then, find it in Agents, as "Fork of" and the first agent's title.

It needs Let this phone do everything for the agent's device. Without it, Fork from here is grayed out and the sheet says where to turn that on. See [Agents and the composer](agents-composer.md) for what a fork takes along and which agents have one.

## Edit from one of your messages on the phone
<!-- id: phones/rewind -->

Take an agent back to just before one of your messages, change the message and send it again.

1. Tap the three dots under your message, next to its time.
2. Tap Edit from here. A sheet counts the replies and later messages that go, says which files go back, and says what already happened and stays. Tap a count, such as 14 commands, to see each.
3. Check the files. A tick such as Put 6 files back is on when the agent's turns changed files nobody else did. Tap a list, such as Someone else may have changed these, to see its files with why each is there, and tap a file to tick or untick it. Files MaxHQ never saved can't be ticked. When no file can go back, the sheet says why in one line.
4. Tap Edit from here under it. Nothing is sent: the message is in the box again, with its pills and files, and the keyboard is up. What you were typing stays, under the message.
5. Change it and send it.

A line in the conversation says when the agent went back, how much it left and how many files went back. Undo there brings it all back, files included, and takes the message out of the box again unless you changed what's in the box or the app restarted since. When a file stayed as it was, because someone changed it at the last moment or since you went back, a sheet names it and says why. If maxd stopped before the files were all back, the line says how many still wait and has Finish next to Undo. Once you send a message, the line has Open what was here before, which opens the old conversation as a new agent.

Edit from here is grayed out while the agent works or waits for you, while your message to it is still on its way, and on a device whose maxd needs an update. The sheet says which. It needs Let this phone do everything for the agent's device, and so do Undo, Finish and Open what was here before. See [Agents and the composer](agents-composer.md) for which files go back, what stays as it is, and when to fork instead.

## Let a phone reach a device over the network

<!-- id: phones/network-access -->
<!-- covers: settings/device/network -->

By default the phone reaches a device over SSH. Turn on Network access in a device's settings to let phones on the same network or tailnet reach it directly, over a connection pinned at pairing.

1. In Settings, open Devices, pick the device and open its Network tab.
2. Turn on Network access. The Port is 7466 by default.
3. The card lists the Addresses for phones the device gives out.
4. A phone paired earlier shows Not signed in on that device in Settings, under Phones. Click New code, then open MaxHQ on the phone within 10 minutes.

Each signed-in phone has Revoke on the card. The phone has to pair again to reach that device.

Your computer keeps each address a device listed in the last 30 days, up to eight, and phones get them after the ones it lists now. A phone away from home can still dial a tailnet address that the device dropped while Tailscale was off. Remembered addresses, under Advanced on the device's Network tab, sets how long and how many. On this computer's own card, a warning says when Tailscale is installed but not connected, such as "Tailscale is off on this Mac", since phones can't reach it over the tailnet until it is.

When the phone can't reach a device this way, the device's page on the phone names the route, such as Tailnet or Local network, and shows where the connection stops: the phone's own network, then Network access, maxd and Agents. When nothing answers at the device's address, it says what to check: Tailscale connected on both the device and the phone for a tailnet address, or the phone on the same network for a local one. When the device answers but nothing listens there, it says to check that Network access is on for the device and that maxd runs there. It keeps saying so while the next try runs.

On an iPhone, iOS asks once whether MaxHQ may use the local network. When Local Network is off for MaxHQ, the device's page says so above the checks, with Open Settings, since a local address can't answer until you turn it on there.

## Add a device by hand on the phone

<!-- id: phones/by-hand -->

A phone can reach a device without pairing through a computer, such as a server with no Mac nearby. The device needs maxd running, and the phone's key in its SSH authorized_keys.

1. On the phone, open Settings and find Devices.
2. Tap Add a device by hand. Under Let this phone in by hand, the phone shows a line for the device. Tap Share to send it to yourself.
3. Add that line to ~/.ssh/authorized_keys on the device. It lets the phone run only maxd proxy.
4. Under Add a device, type the device's Name, its route as user@host:22, and its Host key as ssh writes it, such as a line that starts with ssh-ed25519.
5. Tap Add device.

The devices you add this way sit apart from those your computers list. Adding one with the same name again replaces it.

## Set the address a phone dials

<!-- id: phones/address -->
<!-- covers: settings/device/connection -->

When the phone reaches a device over SSH, it dials the same address your computer uses. Set another one when the phone can't reach that address, such as a name only your computer's SSH config knows.

1. In Settings, open Devices, pick the device, and on its Overview tab open Advanced to find Connection.
2. Under Address for the phone, type where a phone dials it, such as devbox.example.com:22.
3. Leave it empty to use the one your computer uses.

## Get pushes on the phone

<!-- id: phones/pushes -->
<!-- covers: settings/apns settings/fcm -->

Each device pushes to your phone itself, with your own key: an Apple APNs key for an iPhone, a Firebase key for an Android phone. Until a device holds the key the phone needs, it can't push to the phone.

1. On your computer, open Settings, then Phones, and open Phone pushes.
2. Fill in the Key ID and Team ID, choose the Private key file, tick the devices and send it under Send the key.
3. Push keys devices hold lists which device holds which key.
4. On the phone, turn on Notifications in MaxHQ's settings. iOS asks once, and Android 13 and later asks first too.

For an Android phone, send the Firebase key under Android pushes there instead: choose the Service account key file and send it under Send the Firebase key. Firebase keys devices hold lists which device holds it.

An Android phone also needs an app built with your own Firebase project's google-services.json in apps/mobile. A build without one gets no pushes, and its settings say "This build gets no pushes".

After pairing, the Phones card names any device without the key that phone needs, with Add the key file. Every paired device sends pushes. What a push says is sealed to the phone's own key. See [Settings](settings.md).

## Choose which pushes arrive and answer them

<!-- id: phones/notifications -->

The phone's Notifications switches pick the kinds of push you get. Every kind is on until you turn it off.

- Needs input: a permission, a question or a secret, or something an agent asks you to do. Open it to answer.
- Approvals: a run waits for your review on GitHub, such as a release at its signing step. Open it to see the run. See [Runs that wait for your review](approvals.md).
- Error: an agent stopped on an error.
- Finished: a turn ended while you were away, with nothing left for the agent to wait for.
- Updates: an agent asks you to look while it keeps working. Also when an update of an agent CLI brought new models, or failed. A tap on that one opens the device's CLIs.
- Limit: an agent waits for a usage limit to reset, a process uses too much memory or CPU, or a disk of a device runs short of space. Tap that last one to open the device's page, which says how much is free. What can go is listed on your computer, under Finished work in the device's settings. The notice before a reset expires comes under Limit too.

None arrive for the agent on screen. Each button waits for the phone to be unlocked.

- A permission push has Deny, which answers without opening the app. On Android before 12, Deny opens MaxHQ to answer. To allow, open the push and answer in the app.
- A push asking to let one agent reach an agent you didn't name has Allow once and Deny. Allow once lets that one call go and nothing lasts.
- A push asking for access, to lease a test device, start an agent or reach an agent you named, has Allow once, For 1 hour and Deny. For 1 hour allows that kind of call for an hour. For another time, or for good, open the push and answer on its card.
- A push for something an agent asks you to do has Done, Remind me in 1 hour, and Can't do it…, which takes a reason. One that asks for a value has a field to send it in place of Done. One that asks for a secret has Open to enter, since a secret is never typed in a notification. An optional one has Use the fallback now in place of Can't do it….
- An Approvals push has no buttons. Tap it to open the run's card.

A phone app from before these pushes shows only Deny on them until you install the new build. If the phone's system keeps them off, the row says so, with Open Settings.

On Android, prompts can sound while Do Not Disturb is on. Under Sound through Do Not Disturb, Allow opens Android's list of apps with Do Not Disturb access, which Android needs first. The other kinds arrive quietly, as on an iPhone.

## Let a phone do everything

<!-- id: phones/everything -->
<!-- covers: settings/phones -->

Let this phone do everything is a switch on each phone's row in Settings on your computer, under Phones. It's off by default.

1. Open Settings, then Phones, and find the phone.
2. Turn on Let this phone do everything.
3. Read what it allows, then choose Let it do everything, or Keep it off.

With it on, anyone holding the phone could start agents or set them to Auto or Full access, run commands and open shells on your devices, change settings, store or remove sign-ins, copy files out, and cut off your other phones and devices. Adding keys or other phones still needs your computer. It stays on until you turn it off there. A device that isn't connected gets it once it's back.

With it off, the phone can still follow your agents and act on the ones that run:

- Search every conversation, answer prompts, send messages, steer, interrupt, stop, rename and delete agents, and change an agent's model, effort and mode, other than to Auto or Full access.
- Settle, snooze and pin in the inbox, read and write notes, and ask the dispatcher.
- Open, merge, approve, review and link pull requests, run their failed checks again, run, turn on or off and delete scheduled tasks, and start or stop workspaces.
- Change a project's settings, end test machine leases and accept licenses.
- Watch a ! command in an agent's terminal and stop it with Ctrl-C, and continue a session here once it left its terminal.

It can't start, fork or move agents, take one back to a message, set one to Auto or Full access, save a scheduled task, change a device's settings, what a project's new worktrees get, its priority list, the commands it keeps or whether a large project's files are saved, delete the files saved for rewinding, install anything, clone a repository, make, copy or delete workspaces, restore a snapshot, run, undo or finish the move of a container into MaxHQ, take a session over from a terminal that still runs it, ask a device's agents to wind down, turn a webhook on or resume a paused task whose webhook is still on, approve the command a scheduled task runs first, take a project out of yours, remove another phone or linked device, or sign one out, browse folders, agree to a repository's git settings, commit or push an agent's work, run a ! command or one a project keeps, open or watch a shell, type into a terminal, download models, forward ports, stop processes, copy files out, build or reset test machines, change skills, or store sign-ins. Those show grayed out on the phone, and a device that's asked anyway answers "A phone can't do that. To let this phone, turn on Let this phone do everything for it in the Mac's Settings, under Phones." A Windows or Linux device says the computer's Settings there.

The dispatcher doesn't get around it. When such a phone asks it for a change to a device's settings, a CLI update, or an agent in Auto or Full access, the change waits in the plan, and you confirm it on your computer. A plan that gives an agent a permission always waits for your computer, even with the switch on.

## See and limit what agents reach from the phone

<!-- id: phones/agent-access -->

An agent you allowed to run agents reaches the agents it starts. What else it reaches depends on its grant's reach: Its own, Picked, or All on its devices. On the phone you can see that and take access back. You change it on your computer. The phone's labels read PC or computer as above.

- An agent's More has Agent access. What it can reach shows Starts agents, Reach and Expires, the agents and projects you picked, each at Read or Control, and Revoke its permission. Reach, picks and Start agents change only on the Mac, and the screen says so.
- A grant at All on its devices shows a banner with what its agent can read, message and stop, and how many of those agents run in Full access. A grant made before you could narrow it reaches all, and the banner says so.
- Who can reach this agent lists the other agents and keys that reach it, with their level and how: it started it, you picked it or its project, it reaches all on its devices, or you gave it control from your message. Take back ends control given from a message.
- Test devices shows whether it leases test devices: Ask each time, Allowed or Off. Under Allowed it lists the kinds it leases and the devices that host each. Change test devices on your computer.
- Allowed for a time lists what you allowed it from a card with a time limit, each with Until and the time it ends. Remove one early on your computer.
- Settings, Agent tools lists each grant with Starts agents, Reaches and Expires, and a banner while grants still reach every agent on their devices.
- A device's settings have an Agent access card with When an agent needs access it doesn't have: Ask me, the default, or Refuse.

When an agent asks to read, message, interrupt, stop or move an agent it can't reach, its conversation shows a card that names both and says what could go wrong. If you named the other agent in your message, the card offers Allow once, Time limit, Always let the agent read or control it, and Deny. If you didn't, it warns that the idea may come from text the agent read, puts Deny first and offers only Allow once besides. Time limit opens a sheet with 15 min, 1 h, 4 h and 1 day, or hours and minutes you type, and says when it ends. Always needs Let this phone do everything; without it the card leaves Always out and says "This phone can't give lasting access."

An agent that wants a test device or a new agent its access doesn't allow shows an access request card with the same answers: Allow once, Time limit, Always and Deny. See [Permissions](permissions.md).

An agent you mention with @ goes in as a pill at Read, so the agent you message can read it. At Control it can also message, stop or move that agent. A pill starts at Control when the words just before it ask for that, such as "take over @Reviewer". Tap the pill's level to switch it, and the pill keeps your choice.

Sending a pill at Control asks first. Pick how long it Lasts, Until taken back or Until this reply ends, then Allow and send or Keep editing. The box warns when the other agent already controls this one, so each could steer the other. If giving control fails, your message stays in the composer.

Pills stay at Read from a phone without Let this phone do everything for the agent's device. A pill also stays at Read when either agent's device runs a maxd older than control pills, or while MaxHQ doesn't know where the agent runs.

While one agent controls another, both headers show it: Controls on the one that holds it, Controlled by on the other. Each has Take back.

## Remove a phone or pair it again

<!-- id: phones/remove -->
<!-- covers: settings/phones -->

Each phone in Settings on your computer, under Phones, shows the devices that let it in, with Remove and, where it needs one, New code.

- Remove takes the phone off every device. It has to pair again to reach them.
- Not signed in on a device means the phone hasn't signed in there over the network yet. Click New code, then open MaxHQ on the phone within 10 minutes.
- A phone's name is the one typed in This phone's name when it paired, iPhone or Android unless you changed it. Neither your computer nor the phone renames it. To change it, pair the phone again with a new name. The phone's This phone card says so.

On the phone, Paired Macs has Forget, which makes the phone forget that computer's devices and sign out of them.

## Use a phone with more than one computer

<!-- id: phones/several-macs -->

A phone can pair with several computers, each with its own devices. The labels below are the ones for Macs, and read PC or computer as above.

1. On the phone, open Paired Macs and choose Pair with another Mac.
2. Scan the code from Phones in the other computer's Settings. This code adds a Mac, and your other Macs stay paired.
3. Under Show your Macs, pick Together to mix every computer's agents, or One at a time to show one computer's agents, devices and cards.

Forget on one computer leaves the others paired. A device that another computer also lists stays.
