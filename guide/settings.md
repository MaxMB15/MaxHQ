<!--
SPDX-License-Identifier: MIT
Copyright (c) 2026 Max Boksem
-->

# Settings

What Settings holds, where to find each setting, and what its labels do. Settings shows one group at a time, with tabs for the parts of a device's settings, and a few views of their own. Labels here are a Mac's. Where one says Mac, it reads PC on Windows and computer on Linux, so This Mac's app key reads This PC's app key or This computer's app key.

## Open the settings

<!-- id: settings/open -->
<!-- covers: view/settings -->

Click the gear at the top of the window, or press `⌘,` (`Ctrl+,` off a Mac). Settings opens where you left it.

At the top of General, Activity shows a year of agent turns on all your devices as a grid of days, with the total and your streaks. Point at a day to see its date and turns, or go there with Tab and the arrow keys. The phone's settings start with it too, and a tap says the day.

- The left column lists the groups: General, Chat, Notifications, Actions and approvals, Accounts, Devices, Phones, Permissions and Projects. Click one to show it. The one you're in is marked.
- Under More are Skills, Scheduled tasks, Local models, Agent CLIs and Keyboard shortcuts. The first four open in place of the group, with Back at the top. Keyboard shortcuts shows its list over any view.
- A login's Manage and a project's Open also open a view in place of the group. Back, or Esc, returns to the group where you were. A second Esc closes Settings.
- What most people leave as it is folds away at the end of a group or a tab, under Advanced. Click it to open it. A search or a link to something in it opens it too.
- Type in Search settings, or press `⌘F` while Settings is open, to find a setting in any group. The left column lists what has your words under its group, each match marked. Click one to go to the setting itself. Enter opens the first, and the up and down arrows go through the rest.
- A device's settings show for the device you're looking at. When only another device has the setting, the match says which. Type a device's name to go to it, or its name and a setting to find it there.
- Esc clears the search first, and closes Settings once the search is empty.

## Where each setting is kept

<!-- id: settings/where-kept -->

Each card has a tag that says where it applies.

- This Mac, or This PC on Windows and This computer on Linux: the card saves on this computer only. The cards of General, Chat and Notifications, Needs you, Remembered answers and Full Disk Access are kept on this computer.
- Every device: the card covers all your devices, with a row for each one where it differs. Action timing, which each device keeps itself, Approvals, the accounts table, Cursor usage, Other agents, Grants, New permissions, claude.ai pages, Access keys, App keys and the projects list cover every device.
- A device's settings, under Devices, have no tag: a change goes to the device you picked at the top, and to that one only. See [Devices and links](devices.md).
- A project's settings and its skills open from the projects list. See [Projects and workspaces](projects.md).

## Appearance: theme, language and size

<!-- id: settings/appearance -->
<!-- covers: settings/appearance -->

The Appearance card, under General, sets the app's colors, the language of its interface and how big everything is. All three are kept on this computer and apply at once.

- Colors, Theme: System, Light or Dark. System follows your computer's appearance as it changes through the day.
- Language, Interface language: System, English, Nederlands, Deutsch, Français or Español. System follows this device's language.
- Interface size: 80% to 150%, for the text and everything around it. `⌘+` and `⌘-` go one step up or down from anywhere, and `⌘0` goes back to 100%. A window that's too small for it shows everything smaller until it has room.

## Keyboard: copy, cut and paste as raw text

<!-- id: settings/keyboard -->
<!-- covers: settings/keyboard shortcut/copy-with-formatting shortcut/cut-with-formatting shortcut/paste-with-formatting -->

The Keyboard card, under General, sets what your usual `⌘C`, `⌘X` and `⌘V` do, and the keys that do the other. It's kept on this computer. Raw text means nothing changes on the way: you copy what the agent wrote, `**bold**` and all, and another app gets plain text only. Formatted means a copy keeps its formatting, as in most apps.

- Copy and cut, and Paste, each pick Raw text or Formatted for the usual keys. Both start on Raw text, and the other keys, `⌃⇧C`, `⌃⇧X` and `⌃⇧V`, keep formatting. Pick Formatted and that pair swaps. What you picked before stays.
- Copying as raw text puts plain text on the clipboard and no formatted kind. In a reply, a note or a Markdown file, the blocks you select copy as they were written, and part of a block copies as its Markdown, with a link as `[text](url)` and a part of a code block as its code. A selection that runs over several messages has each one's Markdown, with a line for each tool step between them.
- Pasting as raw text types the clipboard's plain text at the caret as it is. A link doesn't turn into a pill. Pasted Markdown shows as it's written, marks and all, in the composer until you send it and in a note until you open it again. Markdown you type yourself still draws as you go.
- Pictures, files and pills paste either way: a screenshot or files you copied go in as pictures and files, a pill or a visual you copied in MaxHQ stays one, and text of 32 KB or more goes in as a file. Text that brings a picture of itself along, such as cells from a spreadsheet, pastes as its text.
- Cutting copies, then deletes the selection. It works only where you can type.
- The three rows under the two are named for what their keys do now: Copy with formatting, Cut with formatting and Paste with formatting while the usual keys are on Raw text, and Copy as raw text, Cut as raw text and Paste as raw text while they're on Formatted.
- The keys hold Control on a Mac too, not Command, and Ctrl elsewhere. To change one, click its key, press the new keys, or Esc to keep the old one. A key that MaxHQ or the system already uses says what for. The key you set here takes it first.
- Reset to default brings back Raw text for the usual keys, and `⌃⇧C`, `⌃⇧X` and `⌃⇧V` with formatting.
- The right-click menu of a selection, the composer, a note and any text field has both ways. Cut, Copy and Paste do what the usual keys do, and so does the Edit menu on a Mac. The items under them do the other, with their keys. Paste as raw text is there too while the usual paste is Raw text. It types the text alone and never takes a picture, a file or a pill. A terminal keeps its own keys and menu.

## Sidebar: Working shelf and snooze options

<!-- id: settings/sidebar -->
<!-- covers: settings/sidebar -->

The Sidebar card, under Chat, sets how the sidebar lists agents: whether busy agents fold away, and the choices in every snooze menu. It's kept on this computer.

- Shelves, Working shelf: turn it on to fold busy agents into a Working shelf. They come back to the top when they need you.
- Snooze options: the choices in every snooze menu, listed soonest first. Each one is In an amount of minutes, hours or days, or Today, Tomorrow or a weekday at a time. A weekday means the next one after today.
- Add option adds one, up to 8. The cross next to an option removes it. Reset to defaults brings back the starting list.

## Composer, Open in and the conversation: spelling, editor, port prompts and edited files

<!-- id: settings/editor -->
<!-- covers: settings/composer settings/open-in settings/file-editor settings/above-conversation settings/in-conversation -->

Five cards under Chat set how you type to agents, where files open, how MaxHQ's own editor works, and what shows above an agent's conversation and in it. They're kept on this computer.

- Composer, Typing, Check spelling: underlines misspelled words in the composer and in notes, with guesses on a right click. Windows and Linux check one language at a time. When Linux has no dictionary for yours, the card says "Spell check has no dictionary for" it, with the package to install.
- Correct spelling automatically: lets macOS fix words, curl quotes and expand text replacements as you type. It needs Check spelling. Off a Mac it's grayed out: "Only on macOS, where the system fixes words as you type."
- Suggest replies: on a Mac with macOS 26 and Apple Intelligence on, shows a likely answer after the cursor when an agent asks something. Tab takes it, and nothing is sent until you press Enter. The model is part of macOS, so nothing leaves your Mac. With Apple Intelligence off, or while macOS still downloads its model, the row says so, and suggestions start by themselves once it's there.
- Wait before suggesting again: how long you stop typing before it suggests again, from 0.5 to 5 seconds.
- Drafts of commit messages: who writes when you click Draft in a commit or a pull request. **Ask the first time** is the start. The model in macOS is free and private, the agent's own account uses its smallest model and counts toward your plan, and a model server you set up can write too. See [Commit, push and open a PR](agents-composer.md#commit-push-and-open-a-pr).
- While an agent works, Enter: Queue waits until the agent finishes, then sends. Steer sends at once, and the agent reads it between steps. `⌘⏎` does the other one.
- Open in, Editor, Default editor: the editor the Open in button and the buttons on file rows use. Pick Last used, MaxHQ, Cursor, VS Code or None. Last used is the one you opened last, and MaxHQ before that. None hides those buttons. An editor your computer doesn't have says "not found".
- Editor, Save by itself: when a file you change in MaxHQ's editor saves. When I say so is the start. Text size, Tab size, Wrap long lines and Minimap set how a file looks. See [Edit files in MaxHQ](agents-composer.md#edit-files-in-maxhq).
- Above the conversation, Conversation, Port prompts: offers to forward or open a port an agent starts listening on, at the top of its view. Off, ports still show in each agent's header. See [Ports and forwards](ports.md).
- In the conversation, Steps of a finished turn: Show all steps keeps every step where it is, which is how it starts. Fold steps folds a turn's tool calls and thinking into one line once it ends. Only the answer folds what the agent wrote on the way too. Each choice shows a small example. See [Agents and the composer](agents-composer.md).
- In the conversation, Files a turn edited: at the end of a turn, shows how many files the agent's edit tools edited, with each file's diff. It's on by default. See [Agents and the composer](agents-composer.md).
- In the conversation, Cards over the conversation: where port prompts, a process that uses too much memory, a stopped agent's **Resume** and cards like them sit. Floating over the text is the default. The conversation scrolls behind them and keeps room for them at both ends, so nothing stays covered. While an approval, a question or an action shows, they fold into one line with their names, and in a small pane the ones that can wait do too. Click the line to open them. In their own strip gives them a band above and below the conversation instead.

## Dispatcher: its account and whether it acts directly

<!-- id: settings/dispatcher -->
<!-- covers: settings/dispatcher -->

The Dispatcher card, under Chat, picks which Claude or Codex account answers the box at the top of the window, and whether the dispatcher makes changes without asking. It's kept on this computer.

- Account, Runs as: pick one of this computer's Claude or Codex accounts. Without a pick, the dispatcher takes the first Claude account, else the first Codex one.
- With no account on this computer, the card says to sign in to Claude or Codex first.
- Changes, Act directly: the dispatcher changes settings, agents and tasks without asking first. Deleting, stopping busy agents and granting permissions still ask. Off, every change waits in a plan you confirm. See [The dispatcher](dispatcher.md).
- Chats, New chat after a pause: when you write again after this long, the dispatcher starts a fresh chat. Pick 15 minutes, 30 minutes, 1 hour, 2 hours, 4 hours or Never. It starts at 30 minutes. It still goes back to an earlier chat on the same topic.
- When this computer's maxd is too old for a setting, the card grays it out and says to update maxd first.
- The dispatcher reads your projects and agents, and can't change your files.

## Accounts: the logins on each device

<!-- id: settings/accounts -->
<!-- covers: settings/accounts settings/cursor-usage -->

The Accounts group has a table with a row for each login agents use, Claude, Codex, Cursor, OpenRouter, GitHub and GitLab, and a column for each linked device.

- Each cell says Signed in, Not signed in or Not installed, for that login on that device.
- GitLab's cells name the hosts each device is signed in to, such as Signed in · gitlab.com.
- OpenRouter's cells say Not set up for a device without an OpenRouter server. After Signed in they add the key's credits, such as Signed in · $7.42 left. Its button offers Sign in only for a device whose server has no key, or while no device is signed in, since one device's key often covers your cloud agents.
- Manage opens the login's own view, with its steps and what each device holds. When a device still needs a sign in, the button says Sign in on that device's name, such as Sign in on devbox, and opens the view with that device picked.
- The Apple push key is under Phones.
- Cursor usage, below the table: a row for each device with Enable Cursor usage, off by default. One device covers the whole account. On a Mac, macOS asks once to let maxd read the Cursor CLI's saved login from the Keychain. On Windows and Linux maxd reads the CLI's auth.json file instead. maxd then asks Cursor for this month's usage through an endpoint Cursor doesn't document, so it may stop working.

## Permissions: between agents and outside tools

<!-- id: settings/agent-tools -->
<!-- covers: settings/other-agents settings/grants settings/new-permissions settings/claude-artifacts settings/access-keys settings/app-keys settings/remembered-answers -->

The Permissions group sets what agents may do to each other, and what tools outside MaxHQ may do on your devices. Between agents comes first, then Outside tools, then Folders and disks on a Mac.

- Other agents: a row for each device with Agents can read other agents, on by default. Off, agents there read only the agents you attach or quote. Starting, messaging or stopping agents always needs your permission. When an agent needs access it doesn't have sets what each device does when an agent wants a test device, a new agent or an agent its access doesn't cover: Ask me, the default, shows a card in its feed, and Refuse refuses the call.
- Grants: Agents allowed to run or reach agents, a table of each agent, key and scheduled task you allowed. Its columns are Who, Starts agents, Reaches, Test devices and Expires. Click a row to change it or Revoke it. A banner says when grants still reach every agent on their devices. Give access from an agent's menu, with Agent access. Moves without asking lists the agents you let move to a device on their own, each with Take back.
- New permissions: Depth, Agents started, Agents at once, Usage cap and Expires after, plus the Devices, Vendors, Accounts, Places and Test hosts a new permission starts with. They start 3 levels deep with no limits. An empty limit is off. Save defaults saves them.
- Depth counts the levels of agents below the one that holds the permission. Limits count agents and usage. They don't fence off files: an agent that should stay away from your files runs in a container, with its permission's Containers setting on Ask or Never.
- claude.ai pages: a row for each device with Claude agents can use claude.ai artifacts, on by default. Off removes Claude Code's Artifacts tools from Claude agents there once their CLI next starts. See [Permissions](permissions.md).
- Access keys, For tools outside MaxHQ, such as a bot: New access key takes a Key name and the device it's kept on, then what it may use and its limits. Make key makes it. Each key shows where its file is, Copy MCP command for the command a tool runs, and Revoke. The page never shows the key itself.
- App keys: the apps each device trusts to do everything there, one row per key, with Remove. This Mac's app key shows the key this computer's app signs with. Make a new app key moves every device to a new key for this computer, and asks first. On Windows and Linux, Where the key is kept says whether it's in the keyring or a file.
- Remembered answers: the answers this computer keeps to the questions that ask for your consent. Auto mode says whether you confirmed it. Forget makes picking Auto mode ask again.
- Full Disk Access, on a Mac: whether MaxHQ has it, what it allows, and Open System Settings to turn it on, so macOS stops asking about each folder. See [Troubleshooting](troubleshooting.md).

See [Permissions](permissions.md).

## Devices: each device's settings

<!-- id: settings/devices -->
<!-- covers: settings/device/status settings/device/connection -->

The Devices group has a device's settings, for the device you pick at the top. This computer comes first. The tab you're on stays as you go from device to device, so you can compare two.

- Overview: All devices, a table with each device's CPU and memory now, its agents and whether its CLIs are up to date. Click a name to go to that device. Under it, Status says how the device is connected, such as its Route and Since when, with Show device for its page, and how its Agent CLIs stand, with Show for theirs. Skill library is here too. Under Advanced is Connection.
- Agents: New agents, Usage limits, Priority list, Settling and, on a Mac or a Windows PC, Sessions outside MaxHQ. Under Advanced: Banked resets, Placement, Alerts and Claude setup-tokens.
- Files: Worktrees, New checkouts, Finished work, Files saved for rewinding and Files in conversations. Under Advanced is Pictures.
- Resources: Idle agents, Memory, Sleep, Terminals and, on a device with Incus, New workspaces. Under Advanced is History.
- Network: Network access, GitLab and GitLab containers. Under Advanced is Remembered addresses.
- Test machines, on a device that can host them.

A tab a device has nothing for doesn't show. See [Devices and links](devices.md) for what each card does.

- Connection: how this computer reaches the device (Reached by), the maxd it runs, its System and its Device ID, plus its protocol and build when the device says them. Select a value to copy part of it, or hover it for a copy button.
- Address for the phone: where a phone dials the device, such as `devbox.example.net:22`. Left empty, the phone uses the one this computer uses.
- A device's page has Settings, which opens its settings here. A link to one of its cards opens the tab it's on at that card.

## Projects: each project's settings

<!-- id: settings/projects -->
<!-- covers: settings/projects -->

The Projects group lists your projects, each with its checkout's folder and the devices that hold one. Open shows the project's settings in place of the group, with General and Skills tabs. See [Projects and workspaces](projects.md).

- Add a project adds one by its folder, on a device you pick. Starting an agent in a folder adds its project too.
- List every folder an agent runs in is off by default, with a switch for each device. Off, the sidebar lists your projects and gathers the rest under Other places. On, every folder an agent ran in on that device shows as a project.

## Scheduled tasks: prompts on a timer or a webhook

<!-- id: settings/scheduled-tasks -->
<!-- covers: settings/scheduled-tasks -->

Scheduled tasks opens as a view of its own, from the left column. It lists a device's tasks: prompts a device sends to an agent once, on a timer, on a webhook or on GitHub or GitLab events. New task makes one.

- With more than one device, the row at the top picks the device whose tasks show.
- New task opens the form: a Name, the Prompt, When it runs (Every some minutes, At a time on chosen days, Webhook, GitHub events or GitLab events), and Where it goes (Sends to and Lives on).
- A webhook task has a Webhook part: Take requests turns it on or off, and Requests it takes says which requests start a run. The URL shows once, after you save.
- Each task shows when it runs next and how it last went, with History, Run now, Edit and a switch to turn it on or off.
- Rotate URL gives a webhook task a new URL. The current URL stops working.
- A device whose `maxd` predates scheduled tasks isn't listed.

## Test machines: where test machines run

<!-- id: settings/test-hosts -->
<!-- covers: settings/device/test-machines -->

The Test machines tab of a device picks which kinds of test machine that device hosts for its agents: iOS Simulator, Android emulator, Linux and macOS VM. It shows on a device whose `maxd` offers test hosts.

- Each kind the device could host has a box. Tick it to host that kind there.
- Once ticked, it shows what the device's `maxd` found, with Build and Reset. Reset ends a lease on it. A Mac can use its own Simulator instead.
- Lease length is how long a lease lasts when the agent doesn't say, 30 minutes by default. Longest lease is the most an agent may ask for, 240 minutes by default. Ends when idle ends a lease after this long without a command, 10 minutes by default.
- On a Mac, macOS VMs at once sets how many VMs run together. Apple lets a Mac run two.
- Which kinds a device could host depends on its system. An iOS Simulator and a macOS VM need a Mac, and Linux a Linux device. An Android emulator runs on a Mac or a Linux device.
- Check again asks the device's `maxd` to look again.
- Only agents on a device lease its test machines. For an agent elsewhere to test on one, start an agent on the device that hosts it.
- The leases agents hold now show on the device's page, under Leases.

## Skills: the library and global skills

<!-- id: settings/skills -->
<!-- covers: settings/skills -->

Skills opens as a view of its own, from the left column. It holds the skill library: the sources projects pick skills from, the skills every agent gets, and a tidy for each device's global skills.

- Sources: the repos and folders the library holds, on one device. Each shows Yours or Third party, with Fetch, Remove, and Push for your own.
- Add a source: Repo or folder takes `owner/repo`, a git URL or a folder path. Name and Branch or tag are optional. Tick A third party's skills to pin them until you update them. Add source adds it.
- Every agent: the Skills every agent gets. They're global on each device, so projects can't take them.
- Global skills: Tidy global skills moves your own global skills into the library, device by device. Undo puts them back.
- A project picks its own skills on its Skills tab. See [Projects and workspaces](projects.md).

## Notifications: alerts, sounds and the badge

<!-- id: settings/notifications -->
<!-- covers: settings/notifications settings/badge -->

The Notifications group sets which alerts this computer shows, which of them play a sound, what the badge on the bell and the Dock badge count, and what questions and actions look like. The Dock badge reads Taskbar badge on Windows and Icon badge on Linux.

- The top line says what the system allows. When MaxHQ's notifications are off there, Open System Settings takes you to them. On Windows it reads Open Windows Settings. Linux has no such button.
- Show notifications: alerts from your agents, in Notification Center on a Mac, the notification center on Windows, and as desktop notifications on Linux. Send a test notification shows one, whichever kinds are on. The first test makes macOS ask. Linux needs a notification server running, or the line reads "This build can't show notifications."
- Alerts, the same kinds as on your phones: Needs input (a permission, a question or a secret, or something an agent asks you to do), Approvals (a run waits for your review on GitHub), Error (an agent stopped on an error), Finished (a turn ended while you were away, with nothing left for the agent to wait for), Updates (an agent asks you to look while it keeps working) and Limit (an agent waits for a usage limit to reset, or a process uses too much memory or CPU). The notice before a banked Codex reset expires comes under Limit too.
- Sounds: Prompts plays one for an alert that waits on you, needs input, a run that waits for your review or an error. Other alerts plays one for Finished, Updates and Limit.
- Badge: Show the badge puts the number of agents that need you on the bell and on MaxHQ's icon in the Dock, the taskbar on Windows, or your dock or panel on Linux. Each agent counts once. Pick what counts: Waiting on you, Finished, Updates, and Failed or stopped with an error.
- macOS hides the Dock badge while MaxHQ's notifications or badges are off in System Settings. Windows and Linux show the count either way. The bell still counts.
- Colors: what questions and actions that wait on you are drawn in. See [Notifications](notifications.md).

## Actions and approvals: what waits on you

<!-- id: settings/actions -->
<!-- covers: settings/needs-you settings/action-timing settings/approvals -->

The Actions and approvals group sets how what waits on you shows, how long it waits, and who watches for runs that wait for your review.

- Needs you: how this computer shows actions, such as what Later offers. See [Notifications](notifications.md).
- Action timing: when an action reminds you, how long it waits and when it closes, for each device. See [Notifications](notifications.md).
- Approvals: which device watches GitHub for runs that wait for your review, how often it checks, which repositories it mutes, whether this computer asks before you approve or reject, whether phones may approve, and how long a run you answered stays on its card. See [Runs that wait for your review](approvals.md).

## Updates: version and checking for updates

<!-- id: settings/updates -->
<!-- covers: settings/updates -->

The Updates card, under General, shows this app's version and where its update stands. Check now looks at once, and Update now installs a newer version.

- Version: the version this app runs, and a line on its update, such as when it last checked.
- Check now looks for a newer version. When one is there, What's new opens its notes and Update now installs it.
- Check for updates automatically: a little after MaxHQ opens, then every few hours. It's kept on this computer.
- A copy that doesn't update itself says why. On a Mac, MaxHQ updates itself only from the Applications folder, so move it there. On Linux, a .deb or .rpm package doesn't update itself, and an AppImage needs a folder you can write to. A copy built from source updates by building the new version. See [Updates](updates.md).

## Privacy: whether MaxHQ counts this device

<!-- id: settings/privacy -->
<!-- covers: settings/privacy -->

MaxHQ never collects data about you. The one thing it can tell the people who make it, and only after you say yes, is that someone used it. It asks once, with "Can we count you?", after an agent has finished a turn. Until you say yes it sends nothing. If you choose No, not now or close the question, it doesn't ask again, and MaxHQ works exactly the same. The Privacy card, under General, changes the answer. On a phone it's in the phone app's Settings, and each device has its own answer.

- Count this device: on, MaxHQ sends one short message on a day you use it, at most once a day. It says that someone used it, on what kind of device, in which version, and if it's their first time that week, that month, ever or since 30 days after that. There's no name or ID in it, nothing about how you use MaxHQ, and nothing about your code, prompts, projects, agents or accounts. Off stops it at once.
- What a yes sends: the message, word for word.
- Last sent: the last message that left this device, and when.
- Privacy policy opens the page that says what happens to the message.
- maxd never sends a count, so servers and containers don't count. A copy built from source doesn't either, and says so here.
- To turn it off on computers you manage, set `MAXHQ_NO_COUNTING=1` or `DO_NOT_TRACK=1` in the environment MaxHQ starts in. Then it never asks there, and the card says which one is set. An app opened from a Mac's Dock doesn't read your shell's profile, so set it there with `launchctl setenv DO_NOT_TRACK 1` before MaxHQ starts, in a login item to keep it after a restart.

## Memory: unload hidden conversations

<!-- id: settings/memory -->
<!-- covers: settings/memory -->

The Memory card, under General, sets how long an agent you can't see keeps its conversation loaded in this app's memory. It's kept on this computer.

- Unload hidden conversations after: 2, 5, 10 or 30 minutes, 1 hour, or Never. It's 10 minutes by default. An agent in a tab behind another, or in a window that's hidden or minimized, keeps its conversation loaded this long. Then it unloads to save memory, and loads again when you come back. Never keeps them all loaded, which uses more memory.
- The phone has its own, under App, Memory in its Settings, for screens you left.
- Each device's memory settings are on its Resources tab, under Devices. See [Devices and links](devices.md).

## Phones: pair a phone

<!-- id: settings/phones -->
<!-- covers: settings/phones -->

The Phones group pairs a new phone with a code, and lists the phones that reach your devices. Add phone starts it. Phone pushes and Android pushes, under them, hold the keys pushes need, and fold away unless a phone waits for one.

1. Under Add phone, tick the Devices the phone can reach.
2. With more than one ticked, pick the one to Pair through.
3. Click Show the code. Scan the code with MaxHQ on the phone: on the phone, choose Scan the code. The pairing code works once, for 10 minutes. A new code doesn't cancel the one before.

- A device without the key a phone needs, APNs for an iPhone or Firebase for an Android phone, says so, since it can't push to that phone. Add the key file goes to the card that sends it.
- Each paired phone shows the devices that let it in, with Remove.
- New code: for the devices a phone hasn't signed in to over the network yet. Open MaxHQ on the phone within 10 minutes.
- Let this phone do everything: off by default, and it asks first. Anyone holding the phone could then start agents that run commands on your devices, change settings, store or remove sign-ins, copy files out, and cut off your other phones and devices. Adding keys or other phones still needs this computer.
- Address for the phone: in each device's Connection card, under Advanced on its Overview tab, where a phone dials it, such as `devbox.example.net:22`. Left empty, the phone uses the one this computer uses.

## Keyboard shortcuts page

<!-- id: settings/shortcuts -->
<!-- covers: settings/shortcuts -->

Keyboard shortcuts, under More, shows every key MaxHQ listens for over any view. Show keyboard shortcuts, `⌘/`, shows the same list. Press a shortcut's key there to give it another.

The list has groups: General, Agents, Sidebar, Inbox, Panes, Find, Composer and Notes, and Other for a key that has no words yet. Keys marked Projects only work only in projects mode. Every key is on [Keyboard shortcuts](shortcuts.md).

## Claude in workspaces: send a setup-token

<!-- id: settings/claude -->
<!-- covers: settings/claude -->

Claude in workspaces sends a setup-token from a login on this computer to the devices that host workspaces, so Claude Code runs in their containers. It's for personal use only. Open it with Manage on the Claude row under Accounts.

1. Under Send a token, pick the Mac login's Account. Windows calls it PC login, and Linux Computer login.
2. Run this in Terminal on the Mac: the view shows the command, such as `claude setup-token`, with a copy button. Off a Mac it says to run it in a terminal on this PC or this computer.
3. Sign in in the browser with the same account.
4. Paste the token the terminal printed into Setup-token, tick the devices, and click Send.

- MaxHQ sends it once to each ticked device's `maxd`, then clears the field. Your computer keeps no copy.
- A device takes a token only once Take setup-tokens is on in its Claude setup-tokens card. See [Devices and links](devices.md).
- Tokens devices hold: Forget deletes a token on its device.
- Sign in again: runs a login's own sign-in on the device that holds it. A logged out login's button says Sign in.

## Codex in workspaces: sign each device in

<!-- id: settings/codex -->
<!-- covers: settings/codex -->

Codex in workspaces signs each device that hosts workspaces in to Codex on its own. Open it from the Codex row under Accounts, then under Sign in, click Continue with ChatGPT next to a device.

1. Click Continue with ChatGPT next to the device.
2. Your browser opens. Sign in there.
3. Repeat for each device. Each one keeps its own sign-in.

- Sessions devices hold: each device's Codex session. Sign out ends the session with OpenAI, then deletes it from the device.
- The session never leaves the device that made it, and containers never hold a token.
- Sign in again: runs a Codex login's own sign-in on the device that holds it.
- With no device that has Incus, there's nowhere to sign in yet.

## Cursor in workspaces: send an API key

<!-- id: settings/cursor -->
<!-- covers: settings/cursor -->

On your computer, Cursor agents run as the Cursor CLI's own login. For containers, send a Cursor API key to the devices that host workspaces. Open it from the Cursor row under Accounts.

- On the Mac, or On this PC on Windows and On this computer on Linux: shows the CLI's account. Use Sign in again, or run `agent login` in a terminal once.
- Send an API key: create a user API key in the Cursor dashboard under Integrations, paste it into API key, give it a name if you like, tick the devices and click Send. The same key can go to every device.
- MaxHQ sends it once to each ticked device's `maxd`, then clears the field. Your computer keeps no copy.
- Keys devices hold: a device holds one key, so sending another replaces it. Forget deletes it on the device.
- Shell rules Cursor saved: Always allow in an earlier MaxHQ also saved the rule in Cursor's own settings, and Cursor then runs commands that start with those words without asking MaxHQ, in every project on that device. Each device with Cursor lists them. Remove makes Cursor ask again; agents already running keep the rule until they start again. MaxHQ now keeps Always allow rules itself.
- Cursor usage, under Accounts, can show the account's usage. Manage usage opens the Cursor dashboard.

## OpenRouter: a pay-as-you-go key for cloud models

<!-- id: settings/openrouter -->
<!-- covers: settings/openrouter -->

OpenRouter gives a device a pay-as-you-go key for cloud models such as GLM. Each device that runs agents on OpenRouter has a key of its own. Open it from the OpenRouter row under Accounts. It's the same OpenRouter as on the Local models page, see [Local models](local-models.md).

- Device: pick the device at the top of the page. The line under it says whether that device is signed in, with its credits, or Not set up.
- Without an OpenRouter server, the page has OpenRouter's form. Type a Spending limit in dollars or leave it empty, then click Sign in with OpenRouter and finish in your browser. Or click Get a key, make one on OpenRouter's keys page, paste it under API key, and click Add.
- With an OpenRouter server, the page has its row: the URL, its credits, Admin key for the account's balance, Sign in again, Test and Remove. Below it are the number of models and Models in Local models, which opens that device on the Local models page.
- A device whose maxd is too old to sign in asks you to update it, and takes a pasted key meanwhile.
- The device keeps the key and never sends it back. To stop it, revoke it on OpenRouter's keys page.
- OpenRouter isn't on the phone. Sign in from your computer.

## GitHub App: pushes and # lookups

<!-- id: settings/github -->
<!-- covers: settings/github -->

The GitHub App lets workspaces push, and lets `#` in the composer find pull requests and issues. Make the App on GitHub, then send its App ID and private key to your devices. Open it from the GitHub row under Accounts.

The view's Steps card has these steps, with links and copy buttons. You do them once.

1. Open https://github.com/settings/apps/new, signed in to the account that owns your repos. For an organization's repos, open the organization's Settings, Developer settings, GitHub Apps instead.
2. GitHub App name: `MaxHQ-<your GitHub login>`. No other app may use the name.
3. Homepage URL: `https://github.com/<your GitHub login>`.
4. Leave Callback URL empty and "Request user authorization (OAuth) during installation" unticked. Tick "Enable Device Flow": it lets you sign in to GitHub on a device, so MaxHQ merges and approves as you there and watches for runs that wait for your review.
5. Under Webhook, untick Active.
6. Under Repository permissions, set Contents, Issues and Pull requests to "Read and write". Set Actions to "Read-only", so MaxHQ sees runs that wait for your review, and Deployments to "Read and write", so a later version can approve or reject them as you. Metadata turns "Read-only" by itself. Leave every other permission at "No access".
7. Under "Where can this GitHub App be installed?", choose "Only on this account".
8. Click Create GitHub App. Copy the App ID from the top of the App's page into MaxHQ.
9. Under Private keys, click Generate a private key. The browser saves a file ending in `.private-key.pem`.
10. Under Send the App, choose or drop that file as the Private key, and tick the devices: each one that hosts workspaces, and any other whose agents look things up with `#`. Click Send. Then Move to Trash, or Move to Recycle Bin on Windows, removes the downloaded file. Your computer keeps no copy.
11. On the App's GitHub page, click Install App, choose your account, choose "Only select repositories" and pick the repos your projects use. Add more later on the same page. MaxHQ finds the installation itself.
12. MaxHQ checks the setup. Each device lists the repos the App reaches.

- Apps devices hold: the repos each device's App reaches, with Check again and Forget.
- Workspaces never see the key. A device hands a session only a one-hour token for one repo of its project.
- An App made before MaxHQ asked for Issues still works, and the check says so. To add it, set Issues to "Read and write" on the App's Permissions & events page, then accept the request under Settings, Applications, Installed GitHub Apps, Configure.
- An App made before MaxHQ watched for runs that wait for your review still works without that. To add it, tick "Enable Device Flow" on the App's page, set Actions to "Read-only" and Deployments to "Read and write" on its Permissions & events page, and save. Then accept the request under Settings, Applications, Installed GitHub Apps, Configure.
- To run failed checks again from MaxHQ, set Actions to "Read and write" on that page and accept the request. Agents' tokens still only read Actions.
- Merge and approve as you: Sign in to GitHub on one device, enter the code GitHub shows and press Authorize. Merges, approvals, reviews, comments and the pull requests you open then go through your own sign-in. Sign out has that device forget it.
- A device without the App still finds pull requests and issues for `#` through `gh`, once `gh auth login` runs there.

## GitLab: merge requests on gitlab.com and your own GitLab

<!-- id: settings/gitlab -->
<!-- covers: settings/gitlab -->

GitLab lets MaxHQ read a GitLab project's merge requests, and merge and approve them as you. Each device that runs agents on GitLab projects signs in to each GitLab host by itself, through your own OAuth application there. Open it from the GitLab row under Accounts.

The view's Steps card has these steps, with links and copy buttons. You do them once for each host.

1. Open https://gitlab.com/-/user_settings/applications, signed in to your GitLab account. On a GitLab of your own, open the same page there: your avatar, Edit profile, Access, Applications. A group's Settings, Applications works too.
2. Click Add new application. Name: `MaxHQ`.
3. Redirect URI: `http://localhost/`. The device flow doesn't use it, but the form asks for one.
4. Untick Confidential. GitLab refuses the device flow for a confidential application.
5. Under Scopes, tick `api` and `read_user`. For a sign-in that only reads, tick `read_api` and `read_user` instead.
6. Click Save application. Copy the Application ID into MaxHQ as the client ID.
7. Under Sign in to a GitLab, type the Host, tick the devices and click Sign in. Each device shows a code of its own. Enter it on the page that opens and click Authorize.

- Host: gitlab.com, or your own GitLab, such as gitlab.example.com. MaxHQ reads a host as GitLab only once a device signs in to it, or glab is signed in to it there. It never guesses from a name.
- Where GitLab is: change it only for a GitLab installed under a path, such as https://example.com/gitlab.
- Sign in with: Device flow takes the Client ID of your application on that host. Token takes a personal access token you made there, with the `api` scope, or `read_api` to only read. A token is pasted on the computer, not the phone, and works on GitLab older than 17.9, which has no device flow.
- Read only: asks only to read. Merge and Approve then stay hidden for that host's merge requests.
- CA certificate: for a GitLab whose certificate chains to a CA of your own, click Choose file and pick its `.pem` file. Each device keeps it with its sign-in. It's chosen on the computer.
- Reset to default puts the host's setup back: GitLab at the host itself, no client ID, reading and acting as you, and the system's own roots.
- Devices to sign in: tick each device whose agents work on that host's projects. With more than one, each gets a code after the one before signs in.
- Hosts: a card for each host with the devices signed in there, who as, how, and when a token expires. Forget deletes the sign-in on that device. Sign in another device fills the form with that host.
- A device where glab is signed in to a host reads it through glab without merging or approving. Sign glab out there with `glab auth logout --hostname <host>`.
- Each device keeps its sign-ins in its secrets folder and never sends them back, not to the app, a phone, another device, an agent or a container.
- How often a device reads GitLab is in the GitLab card on its Network tab, under Devices.

## GitLab reads: how often a device reads GitLab

<!-- id: settings/gitlab-reads -->
<!-- covers: settings/device/gitlab-reads -->

The GitLab card, on the tab of a device signed in to a GitLab, sets how often its maxd reads merge requests and checks for GitLab events. gitlab.com counts every request against one limit for you, your browser, glab and git over HTTPS, so these read more slowly than GitHub's.

- Read open merge requests every: for each project an agent there works in. 2 minutes by default.
- Read an active merge request every: one whose agent worked in the last half hour. 2 minutes by default.
- Read a quiet merge request every: 10 minutes by default.
- Leave for you each hour: requests the device never spends, 1,000 by default. Leave for you each minute: 20 by default. gitlab.com allows 5,000 an hour and 100 a minute for each person.
- Check for events every: how often a GitLab events task's project is checked while it has no webhook of this device's. 2 minutes by default.
- Check behind a webhook every: how often it's checked while its webhook delivers, in case one is missed. 15 minutes by default.
- Each picks from presets or Custom…, which takes a number you type.
- Reset to default puts them all back.

## GitLab containers: tokens for a GitLab project's workspaces

<!-- id: settings/gitlab-containers -->
<!-- covers: settings/device/gitlab-containers -->

The GitLab containers card, on the tab of a device that makes workspaces, sets the tokens its containers of GitLab projects clone and push with. Your own sign-in reaches every project you can, so it never goes into a container. Each workspace gets a token for its project alone instead: one the device makes with your sign-in to that GitLab, or one you give it.

- A token the device makes is a project access token named after the workspace, such as MaxHQ workspace mhq-app, with the Developer role. Making one needs your sign-in to that host on the device, not Read only, the Maintainer role on the project, and Premium or Ultimate on gitlab.com. Where it can't, the workspace says why, and a token you give works instead.
- Each token lasts: 1 day by default, up to 30. GitLab ends tokens at midnight UTC, so one lasts up to a day more.
- Make the next one: 6 hours before the last one ends, by default, for a container an agent uses. The old one is revoked. A container no agent used lets its token run out, and its next clone or push makes another.
- Let agents use GitLab's API: on by default. It gives the token the `api` scope beside `read_repository` and `write_repository`, which glab and opening a merge request through the API need. Off, agents clone and push, and open a merge request with `git push -o merge_request.create`.
- Each picks from presets or Custom…, which takes a number you type. Reset to default puts all three back.
- Container tokens lists the tokens the device holds, each with its project, what it may do and when it ends. Revoke ends one the device made, and the workspace's next clone or push makes another. Forget drops one you gave from the device; it stays on GitLab until you revoke it there.
- Give a token for a project takes a project access token, or a fine-grained token made for that project alone, with `write_repository`. Type the Host and the Project's full path, such as group/app, paste the Token and click Send. The device checks the token reaches that project alone and may push before it keeps it, and turns down your own personal access token. It's pasted on the computer, not the phone.
- Deleting a workspace revokes the token made for it. Inside the container, git's credential helper and a `glab` wrapper answer for that project on that GitLab only, and a container of a GitLab project has to reach that host's HTTPS port, so a GitLab on a private address can't serve one.

## Phone pushes: the APNs key

<!-- id: settings/apns -->
<!-- covers: settings/apns -->

Phone pushes, under Phones, sends an Apple APNs key to each device, so it can push alerts to your phones. One key works for every device and every phone.

The card's steps have links and copy buttons.

1. Open https://developer.apple.com/account/resources/authkeys/list, signed in to the Apple developer account the MaxHQ phone app is built with.
2. Click the plus button, name the key, such as `MaxHQ pushes`, tick Apple Push Notifications service (APNs), and click Continue, then Register.
3. Copy the Key ID from the key's page into MaxHQ. It's 10 letters and digits.
4. Click Download. The browser saves `AuthKey_<Key ID>.p8`. Apple lets you download it only once.
5. Copy your Team ID into MaxHQ. It's at the top right of the developer account, or under Membership details.
6. Under Send the key, choose or drop the `.p8` file as the Private key, tick the devices that push to phones and click Send. Then Move to Trash, or Move to Recycle Bin on Windows, removes the downloaded file. Your computer keeps no copy.

- Push keys devices hold: a device holds one key, so sending another replaces it. Forget deletes it, and that device stops pushing.
- What a push says is sealed to the phone's own key, so Apple can't read it. On an iPhone with iOS 26 or later, the seal also holds against a quantum computer that someone may have years from now. An older iPhone gets the seal it opens.

## Android pushes: the Firebase key

<!-- id: settings/fcm -->
<!-- covers: settings/fcm -->

Android pushes, under Phones below Phone pushes, sends a Firebase service account key to each device, so it can push alerts to your Android phones through Firebase Cloud Messaging. One key works for every device and every Android phone. A device needs a `maxd` that knows Android pushes; an older one says to update it first.

1. Open https://console.firebase.google.com, signed in to the Google account that owns the Firebase project the MaxHQ Android app is built with, and open that project.
2. Click the gear beside Project Overview, choose Project settings, and open the Service accounts tab.
3. Click Generate new private key, then Generate key. The browser saves a JSON file named like `<project>-firebase-adminsdk-<id>.json`. Firebase shows the key only this once.
4. Under Send the Firebase key, choose or drop the JSON file as the Service account key, tick the devices that push to phones and click Send. Then Move to Trash, or Move to Recycle Bin on Windows, removes the downloaded file. Your computer keeps no copy.

- Firebase keys devices hold: each line names the key's project and service account. A device holds one Firebase key, so sending another replaces it. Forget deletes it, and that device stops pushing to Android phones.
- To revoke the key itself, delete it under the service account's Keys in the Google Cloud console.
- What a push says is sealed to the phone's own key, so Google can't read it. The seal also holds against a quantum computer that someone may have years from now.
