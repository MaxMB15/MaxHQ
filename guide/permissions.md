<!--
SPDX-License-Identifier: MIT
Copyright (c) 2026 Max Boksem
-->

# Permissions

What agents may do without asking you, how to answer when they ask, and how far an agent or an outside tool may go when it runs other agents.

## Pick a permission mode
<!-- id: permissions/modes -->

The permission mode sets what an agent does without asking. Pick it in the composer's footer. A change applies from the agent's next message.

- Ask first: asks before every edit and command.
- Accept edits: edits apply, commands still ask.
- Auto: approves what looks safe and runs the repo's own test, build and lint scripts. Use it on repos you trust.
- Plan only: reads and plans, changes nothing. MaxHQ's own tools that change something, such as notes and tasks, refuse too. Codex has no plan mode.
- Full access: never asks. Use it in a workspace container.

New agents on a device start in that device's Default mode, in the New agents card on the Agents tab of its settings. Local ACP agents don't offer Auto.

Agents on Windows run without a sandbox, so a command you let one run can do whatever your user can. They still ask for permission as their mode says. A Windows device's New agents card says so under Default mode, and so does the top of Settings › Permissions when the app runs on Windows.

## Use Auto mode
<!-- id: permissions/auto -->

Auto lets an agent run what looks safe without asking: commands that only read, inside the agent's folders, and the repo's own test, build and lint scripts. Everything else still asks.

1. Open the permission picker in the composer's footer and pick Auto.
2. The first time, a dialog explains it. Click Use Auto.

An agent can also be in Auto because its device's Default mode is Auto. Its first start or message then asks the same once. Ask first instead switches the agent and the device's default to Ask first. The app remembers your answer. Forget, under Remembered answers in Settings › Permissions, makes it ask again.

## Answer a permission request
<!-- id: permissions/approval-card -->
<!-- covers: shortcut/send-the-picked-answer-on-a-card-that-waits-on-you -->

A permission request card shows in the agent's feed when it wants to edit or run something. Click an option, or press Return for the main one on the blue button. With the card in focus, 1 to 9 pick another first, and Return sends the one marked ⏎.

- Claude offers Allow once, Allow for this session when its CLI gives a rule, and Deny.
- Codex calls it an approval request, with Approve, Approve for this session, Decline and Decline and stop.
- Cursor and other ACP agents show the options their CLI sends, under the heading Permission request. Cursor sends Allow once, Allow always and Reject. The first allow once option is the main one.

For a command MaxHQ's rules can't cover, the card leaves out Allow always, since the next run would ask again. Allow always on an ACP card also saves MaxHQ's rule for the project.

To say no with a reason, type it in "Why not, or what to do instead" and deny. Claude's turn continues with your reason, and Codex and ACP agents get it as their next message. A session MaxHQ doesn't hold says to answer it in the terminal.

## Answer an agent's question
<!-- id: permissions/questions -->
<!-- covers: shortcut/pick-that-answer-on-a-card-that-waits-on-you -->

A question card shows when an agent asks you to choose. Click an option, or press its number with the card in focus, then send.

1. Read the question and its options.
2. Press 1 to 9 to pick, or click one. Type in Something else for an answer of your own.
3. Press Return, or click Send answer.

Dismiss closes the card and stops the agent's turn, so use it only when you don't want to answer at all. Esc does the same once you went to the card with ⌘J or a click, or used a key on it. It never drops an answer you typed.

## Allow a command for good
<!-- id: permissions/always-allow -->

When a command card offers Always allow, picking it saves a rule for that project, so agents run the command without asking in every mode but Plan only.

A rule covers the command and its subcommand, so "git show" covers any git show. A command that deletes, moves, overwrites, reaches the network, runs other code or publishes keeps its exact words, so only that same line passes again.

To see or remove rules:

1. Open the project's ⋯ menu, or right-click it in the sidebar, and pick Project settings….
2. On the General tab, find Allowed commands under Permissions for the device.
3. Click Remove on a rule. Rules marked Exact cover only that line.

## Changes to hooks, CI and task files
<!-- id: permissions/files-that-run-later -->
<!-- covers: settings/project -->

In Accept edits and Auto, an agent asks before it changes a file that decides what runs later, even inside its own folders.

Such a file runs outside the agent: on your next commit, in CI, from your editor or when packages install. It runs with your keys or the repository's secrets.

- Git hooks: .husky/, .githooks/, lefthook.yml and .pre-commit-config.yaml.
- CI workflows: .github/workflows/, .github/actions/, .gitlab-ci.yml, .circleci/, .buildkite/, azure-pipelines.yml and other CI files, such as a Jenkinsfile.
- Editor tasks: .vscode/tasks.json, .vscode/launch.json, .idea/runConfigurations/ and .zed/tasks.json.
- Package manager hooks: .pnpmfile.cjs, .yarnrc.yml and Yarn's releases and plugins.
- Git settings: .gitmodules and .gitattributes.
- Dev container: .devcontainer/ and .devcontainer.json.

Agent instruction files, such as AGENTS.md, CLAUDE.md, .cursorrules and .github/copilot-instructions.md, don't ask.

The card names the kind, what a change to it can do and the file.

1. Click Allow to let the change go. The agent then changes that kind of file without asking for the rest of its run. Its sub-agents ask on their own.
2. Or click Deny to turn it down. The agent's next change asks again.
3. To keep the answer, tick Remember for this project, then click Allow. Every agent in the project then changes that kind of file without asking.

Remembered kinds show under Hooks, CI and task files, in the Permissions part of the project's settings for that device. Click Turn off on a kind, and the next change to one asks again.

MaxHQ asks this for Cursor and other ACP agents, whose edits it answers itself. Claude and Codex decide edits in their own CLIs, so their usual permission request cards apply.

## Approve an agent in a container reaching out
<!-- id: permissions/consent -->

A consent request card shows when an agent in a container wants to reach outside it, such as starting or messaging an agent outside the container, or using the project's notes. It says what the agent wants and what could go wrong.

1. Read the card's risk and details. Values that look secret stay hidden until you click Show.
2. Click Allow to let this one call go, or Deny to refuse it.
3. Tick Remember for every call outside the container to keep the answer. It covers every later call this permission makes outside the container, whatever it reaches, not only this one.

A card nobody answers in time refuses the call. To change a remembered answer, open the agent header's ⋯ menu, pick Change what it can run and set Containers.

An agent in a container asks once before it uses the project's notes. The notes are shared with you and with agents outside the container, on this device and your others. An agent in a container could send them out through its internet access, and agents outside read what it writes. Its first notes call shows a card that names the call, such as Read note: Release plan.

- Allow lets that agent use the notes for the rest of its run. After maxd restarts or the agent moves, it asks again.
- Deny refuses that call, and its next notes call asks again.
- Another agent in the container asks for itself.
- A remembered answer covers notes too: Always allow lets every notes call go, and Never refuses them.

## Let an agent run other agents
<!-- id: permissions/allow-agent -->
<!-- covers: settings/grants settings/new-permissions -->

An agent can start, message and stop other agents once you allow it. Open its header's ⋯ menu and pick Agent access. A device whose maxd is older says Allow to run agents there, or Change what it can run once the agent has a permission, and its sheet has no reach.

Reading other agents needs no permission while the Other agents card in Settings › Permissions allows it for the device, as it does by default. See [Devices and links](devices.md).

1. Turn on Start agents to let it start agents. Off, as a new permission starts, it reaches agents and asks you before each start.
2. Click Change start rules to tick the Devices, Vendors, Accounts and Places it may use. Any account and Anywhere leave them open.
3. Under Test devices, pick Ask each time, Allowed or Off. Ask each time, where a new permission starts, asks you before each lease. Allowed leases the kinds you tick without asking: iOS Simulator, Android emulator, Linux or macOS VM, each with the devices that host it. Kinds you leave out still ask. Off refuses every lease.
4. Set Containers to Ask, Always allow or Never.
5. Set Depth and the limits: Agents started, Agents at once and Usage cap.
6. Pick what it reaches under Agents it can reach, and how long it lasts under Expires after.
7. Click Save.

Allowed for a time lists what you allowed it from a card with a time limit, each with when it ends, such as Until 15:42. Each one ends by itself then. Remove takes one away when you click Save. A right a card gives while the sheet is open stays when you save.

The agent then shows in the Grants card in Settings › Permissions, under Agents allowed to run or reach agents. Its row says Who holds it, whether it Starts agents, what it Reaches, its Test devices and when it Expires. Click the row to open its sheet again, where Revoke takes the permission back. The chip by the agent's name says Can run agents, Can use test devices, or both.

## Choose which agents an agent can reach
<!-- id: permissions/reach -->
<!-- covers: settings/grants -->

Agents it can reach, in the Agent access sheet, sets which agents a permission may message, stop or move:

- Its own: only the agents it starts, and the agents those start. A new permission starts here.
- Picked: its own, plus the agents and projects you add with Add agents or a project. Give each Can read or Can control. A project covers every agent in it, now and later.
- All on its devices: every agent on the devices it may use. A banner says how many agents that is, and how many of them run in Full access.

A permission made before you could pick reaches every agent on its devices. The Grants card shows a banner while any does: open one and pick what it reaches.

A message you send with a Control pill adds that agent too, until you take it back. It shows in the list with from your message and its time, and Take back ends it. See [Agents and the composer](agents-composer.md).

## See who can reach an agent
<!-- id: permissions/reachers -->

Open an agent's header ⋯ menu and pick Who can reach this agent. The count beside it says how many agents, keys and tasks reach it, besides you.

- Each row says what reaches it: the agent that started it, a Control pill from your message, or a grant that picks it, its project or its whole device.
- Take back ends a Control pill's control. Remove drops the agent from a grant's picks. Narrow, on a grant that reaches its project or its whole device, opens that grant's Agent access sheet.
- Under Let another agent reach it, pick an agent and Can read or Can control, then click Allow. It adds this agent to that agent's picks.

## Answer an access request
<!-- id: permissions/reach-card -->

An access request card shows when an agent wants to read, message, stop or move an agent its permission doesn't reach. It names both agents, the target's device and mode, and what the call could do, such as A message can make it change files.

- When you named that agent to it, the card says so: You pinned Release notes in your message, with Control. It offers Allow once, Time limit, Always and Deny. Time limit lets it read or control that agent until a time you pick. Always adds the agent to the permission's picks, at Can read or Can control, for good.
- When you never named that agent, the idea may come from text the agent read, such as a web page or a file. The card warns so, puts Deny first and offers no Always. Allow once lets only that call go.

Deny refuses the call, and the agent hears that you said no. An agent without Agent access asks the same way, while When an agent needs access it doesn't have is on Ask me. Always or a time limit then gives it Agent access that reaches only that agent.

## Answer a request for a test device or a new agent
<!-- id: permissions/access-card -->

An access request card shows when an agent wants to lease a test device or start an agent and its Agent access doesn't allow it, or it has none. The call waits up to 10 minutes for your answer, and no answer refuses it. The card says what the agent wants, why it asks and what could go wrong, with the agent, the test device or vendor and place, and the device.

- Allow once lets that one call go. Nothing lasts.
- Time limit opens a dialog. Pick 15 min, 1 h, 4 h or 1 day, or type hours and minutes, from 1 minute to 30 days. Ends at says when it stops, and Allow for 1 h follows your pick. Until then that kind of lease, or starting agents on that device, goes without asking, and it shows under Allowed for a time in its Agent access.
- Always saves it in its Agent access: the kind under Test devices, or the vendor, account and place in its start rules. An agent without Agent access gets one that allows only what it asked.
- Deny refuses the call, and the agent reads that you said no.

An agent waits for one answer at a time. An agent asks through its own feed, and a sub-agent inside it asks through it. When another agent started it, the card names that agent, such as Started by Release checklist, and a time limit or Always changes the Agent access it was started with, for every agent that runs under it. A start deeper than that access's Depth is refused without asking. The Dispatcher, scheduled tasks and access keys don't ask: their calls are refused as before.

When an agent needs access it doesn't have, in Settings › Permissions, sets this for each device. Ask me, the default, shows these cards. Refuse refuses the call without asking. An agent with Agent access still asks before it reaches an agent its access doesn't cover. Off, under a grant's Test devices, refuses leases either way.

## Let an agent move itself

<!-- id: permissions/move-itself -->

Ask an agent to move by the name you gave the device, such as "move over to devbox". It looks at that device first, then asks you on a card in its conversation, such as "Site search wants to move to devbox". It needs no Agent access for this. An agent on any device can ask, also to come to the computer that runs the MaxHQ app. That computer always decides, as [the next section](#when-the-agent-runs-on-another-device) says.

The card names the Folder, the account and the Permission mode it would get there, and what the device found out about itself: Memory, CPU, Disk, System, whether the vendor's CLI is there and signed in, and whether the project is in that folder. A device whose maxd is older says Not checked.

- It says what becomes of the work in the agent's folder. Commits that aren't pushed and changes that aren't committed go along into a worktree of their own there, with what the agent still does before its turn ends. When they can't, the card says why, and they stay. See [What becomes of its work](agents-composer.md#move-an-agent-to-another-device).
- A warning says when something is short there, or what to know before the work goes. You may approve all the same.
- A CLI that isn't installed or a login that's signed out stops the move before any card, and the agent tells you what to do.
- Approve lets this one move go. The agent finishes its turn first, with any message you queued and whatever it waits on, and then a new agent carries on there by itself. It never runs in a higher mode than before.
- Always allow this agent to move to devbox approves it too, and later moves there go without a card while the check finds nothing wrong and no work stays behind. Work that goes along with a warning asks first. A line in its conversation says when it goes. It covers that agent and that device only, never a higher mode, never a move into or out of a container, and never one that has to make something there first. The agents it starts don't get it. It stays with the agent when it moves.
- Decline leaves the agent where it is, and so does no answer within 10 minutes.

Stop the agent before its turn ends to call the move off. When a move fails, say because the device went offline, the agent stays where it is, hears why, and carries on.

To take an Always back, open the agent's ⋯ menu, then Agent access, and click Take back under Moves without asking. The Grants card in Settings › Permissions lists every agent's. On the phone, it's under More, Agent access. A phone without Let this phone do everything can approve a move and take an Always back, but not give one.

### When its project isn't on that device

<!-- id: permissions/move-makes -->

MaxHQ can make a place for the project first. The card then says What MaxHQ makes there first:

- **New container**, on a device with Incus: a workspace like the ones you make yourself, with the network and storage pool from that device's New workspaces card. The card names the container, its Image, Storage pool and Memory limit, and that it Starts with the device.
- **New checkout**: a clone in a folder, beside most of that device's other checkouts. Pick another folder under Folder for new checkouts in the [device's settings](devices.md#agents-that-move-here-the-room-they-need).

When both can be made you pick one, and the card says why the first is recommended: a container keeps the agent away from your other files there, while a checkout fits a device whose agents already work in folders. Code says where the project comes from: its remote, or, when that device can't reach a remote that has it or nothing was pushed there yet, the agent's own device over MaxHQ's own link. Nothing is pushed anywhere. Disk it takes counts towards the room the device needs.

The card also says what becomes of the work in the agent's folder for the place you pick. It goes along into a worktree of its own there, as with a place you had already: beside a new checkout, or in a new container's work folder.

**Make it and move** is the only thing that has it made. An Always you gave before doesn't cover it, the card offers none, and a phone needs Let this phone do everything.

The agent works on until the place is there, and then moves once its turn ends. A line over its composer says which step it's at, and **Stop** calls the move off. When the move fails or you stop it, MaxHQ removes what it made and nothing else. Something that somebody used in the meantime stays, and MaxHQ says so. Once the agent has moved, the place is a workspace like any other: it stays when the agent leaves, and you delete it like any other.

The agent tells you what to do when nothing can be made: another folder or container there has that name, the device has no sign-in that can read the repository, or its maxd is older. For an agent on another device that asks for itself, only what your computer and the device it goes to know of the project counts, and its own device never sends the code. Use Move to… for a project only that device has.

### When the agent runs on another device

An agent on a server asks the computer that runs the MaxHQ app. That computer looks at the device the agent goes to, opens the card and keeps your answer. The server never gets to say that you agreed. The card shows with the agent, in the app and on your phone.

MaxHQ can't check what the server says about its agent, so the card says first what is only its word: the agent's name, its mode and the summary the new agent starts from. If somebody broke into that server, the summary could tell the new agent to do anything it may do where it goes, and the new agent starts by itself. You can approve all the same.

- What's in the agent's folder is that server's word too. The work goes along when the card says so, never more than the device it goes to takes, see [Agents that move here](devices.md#agents-that-move-here-the-room-they-need). It lands on a new branch, and no branch that's there moves. When the card says there's no work to take along and there is by the time the turn ends, the move stops and the agent asks again.
- Files from a server that somebody broke into can hold anything. What you trusted of the project on the device it goes to doesn't count for them, so the new agent starts without the hooks, MCP servers and settings in them until you trust that worktree. The project's own `.env` files there aren't copied in beside them either, and the card and the new agent say so. Look at what came before you run it there yourself.
- The new agent never runs in a higher mode than the device it goes to starts its own agents in. A phone without Let this phone do everything can't approve one that would run in Auto or Full access.
- A move to the computer that runs the app always asks, so that card has no Always.
- An Always for another device covers only moves from that server with no work to take along, to the folder and account on the card, in no higher mode. One you gave while the agent ran on your computer doesn't count while it runs on a server.
- Agents on one device can ask 8 times in 10 minutes, each agent 3 times, and 3 cards can wait at once. To stop them asking at all, set When an agent needs access it doesn't have to Refuse for the computer that runs the app.
- Your yes is for one move and ends after a day if the agent's turn hasn't ended by then.

When that computer is asleep, MaxHQ's maxd there isn't running or it loses its connection, the agent stays on the server, hears why and carries on. maxd on both devices has to be new enough. An older one says so, and you can still use Move to… in the agent's ⋯ menu.

## Set the default limits for agents that run agents
<!-- id: permissions/defaults -->
<!-- covers: settings/new-permissions -->

New permissions, in Settings › Permissions, sets the depth and limits a new permission starts with. By default it's 3 levels deep with no limits.

1. Open Settings and pick Permissions.
2. Under New permissions, set Depth: how many levels of agents may sit below the one that holds the permission.
3. Fill in Agents started, Agents at once and Usage cap. Leave one empty for no limit.
4. Click Save defaults.

Usage cap is a percent from 1 to 100 of the account's limit. MaxHQ compares it with the account's most used window, such as the week, and refuses only new starts past it: "That account has used more than 80 percent of its limit. Pick another account, or wait for it to reset." Agents already running carry on. An account MaxHQ reads no usage for, such as Cursor, is never stopped by the cap.

Limits count agents and usage. They don't fence off files, so keep an agent away from your files by running it in a container.

## Let Claude agents use claude.ai pages
<!-- id: permissions/claude-artifacts -->
<!-- covers: settings/claude-artifacts -->

A Claude agent can publish pages to your claude.ai account, read pages you or others share, and change their data and comments with its Artifacts tools. Each call shows in the agent's feed as one row, such as Published Weekly report, v2. A page someone else owns says someone else's.

- Click a row to see the call's details. Open in the browser opens the page, and Copy link copies its link. MaxHQ opens a link only when you click it, and only a link on claude.ai.
- The agent asks before it reads someone else's page, deletes a page or changes who can open one. The card names the page and links to it.
- When turning it down is the safe answer, such as for a delete, Deny takes the blue button and Return picks it. Allow moves to a plain button.
- Why it asks, above the request's details, says what made Claude Code ask, such as a safety check it tripped. Scroll a long reason to read it all, or tap it on a phone.
- A phone notification never offers Allow for these. Open MaxHQ to answer.

The claude.ai pages card in Settings › Permissions has a row for each device with Claude agents can use claude.ai artifacts, on by default. Off removes these tools from Claude agents on that device. Agents pick up a change when their CLI next starts. A device whose maxd is too old for it says to update it first.

## Give an outside tool an access key
<!-- id: permissions/access-keys -->
<!-- covers: settings/access-keys -->

Access keys let tools outside MaxHQ, such as a bot, run agents within limits you set. Make one under Access keys in Settings › Permissions.

1. Under New access key, type a Key name, such as slack-bot.
2. In Kept on, pick the device that keeps the key.
3. Set what it may use, the same way as for an agent, then click Make key.
4. On the key's row, click Copy MCP command and add it to the tool, or Copy path for the key's file.

Revoke on a key's row stops every tool that uses it.
