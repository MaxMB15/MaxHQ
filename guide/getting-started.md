<!--
SPDX-License-Identifier: MIT
Copyright (c) 2026 Max Boksem
-->

# Getting started

What MaxHQ does, a tour of its window, and how to start your first agent.

## What MaxHQ does
<!-- id: getting-started/what-maxhq-does -->

MaxHQ starts and watches coding agents, such as Claude Code, Codex and Cursor, on your computer and your other devices, all from one window. The app runs on macOS, Windows and Linux, and a phone app on iPhone and Android.

Each device runs a small service called maxd. It starts the agents, keeps their conversations and answers the app. The app shows the agents of every device together, grouped by project, so an agent on devbox sits next to one on your computer when both work on owner/repo.

An agent you start yourself in a terminal shows up too. MaxHQ follows it there, and you can take it over later; see [Agents and the composer](agents-composer.md).

## Take the tour
<!-- id: getting-started/tour -->
<!-- covers: view/tour-first settings/tour -->

**Your first agent** is a tour of about two minutes in which you start a real agent, answer it and look at what it changed. A second chapter, of about a minute more, does it by asking the dispatcher. The window dims a little around the one control each step is about, and the step ends once you've used it.

1. On the first screen, press **Show me around**. Later, open **Tour and help** in Settings and press **Start the tour**.
2. If no agent is ready on this computer yet, the first step waits until you install or sign in to Claude Code, Codex or Cursor.
3. Agree to the **Sample project**, a folder named maxhq-sample in your home folder with one small web page in it.
4. Follow the steps: open New agent, start the agent on the task that's filled in, answer what it asks, and open its changes.
5. Press **Finish here**, or go on with the dispatcher: ask it what your agent changed, have it pass your agent some work, and have it schedule a weekly check. Each request is filled in, and Enter sends it.
6. At the end, move the sample project to the Trash with its agent and the scheduled task, or keep them. Either way MaxHQ stops the agent, and the task won't run.

- The agent is a real one, so the tour uses a little of your plan. It runs on a small model when your login lists one, else on the CLI's default. The dispatcher runs on a Claude or Codex plan, so without one the tour leaves its chapter out.
- An agent does something else each time. When it doesn't ask, takes long, is signed out or fails, the card says so and has a way on.
- **Skip** and **Back** are on every step. Skip halfway asks what to do with the sample project. If you quit, **Go on with the tour** picks it up again.
- Every click still works during a tour. **Take me there** brings back a control that isn't on screen. F6 goes to the tour's buttons and Esc back to the control.

## Have MaxHQ show you how
<!-- id: getting-started/show-me-how -->
<!-- covers: settings/tour -->

**Show me how** walks you through a common job on your own agents and devices: **Ask the dispatcher**, **Start an agent**, **Answer an approval**, **Review and commit**, **Change an agent's model**, **Connect a device**, **Pair a phone** or **Schedule a task**.

- In Settings, open **Tour and help** and press **Show me** next to the job. A job there's nothing to show on now, such as an approval while no agent waits, says what it needs.
- In the command palette (⌘K), type what you want to do, such as "how do I commit".
- Ask the dispatcher, such as "how do I pair a phone?", and click the Show me link in its answer.

**Offer to show me how** lets MaxHQ put one line at the foot of the sidebar when there's something new to show. Turn it off in the same place.

## Find your way around the window
<!-- id: getting-started/window -->
<!-- covers: shortcut/show-or-hide-the-sidebar shortcut/resize-the-sidebar-on-its-edge-with-focus -->

The sidebar on the left lists your agents, the main area shows the ones you open, and the title bar holds the dispatcher, usage and Settings. The keys on these pages are a Mac's. On Windows and Linux, ⌘ reads Ctrl and ⌥ reads Alt; see [Keyboard shortcuts](shortcuts.md).

From left to right, the title bar has:

1. The sidebar button, which hides or shows the sidebar (⌘B).
2. The sun button, **Keep the screen on**, which stops the screen dimming and your computer sleeping, on battery too. Closing the lid still sleeps it.
3. The **Ask the dispatcher** box. See [The dispatcher](dispatcher.md).
4. The usage meter, with **Plan usage** for each account, the **Fullest context windows** and **Check usage now**.
5. The bell, which counts the agents that need you. Click it for **Now** and **Earlier**; see [Notifications](notifications.md). ⌘J opens the next agent waiting on you.
6. The gear, which opens Settings (⌘,).

To make the sidebar wider or narrower, drag its edge, or give the edge focus and press the Left and Right arrows.

## Go to anything with ⌘K
<!-- id: getting-started/command-palette -->
<!-- covers: shortcut/open-the-command-palette -->

Press ⌘K to open the command palette over the window. It finds your agents on every device, what was said in their conversations, projects, notes, devices and settings, and runs commands, such as Split right, Change the model and Commit its changes.

1. Type part of what you're after. An agent matches on its title, project, device and branch, and settled agents show up too.
2. Move through the list with the Up and Down arrows.
3. Press Enter to open the line. ⌘Enter opens an agent, a message or a note in a split.

Before you type, it lists **Needs you**, then **Opened last**, then the **Commands** used most. Type `>` first to see only commands, such as `> settle`.

- Picking a project opens the New agent form for it. Picking a device opens its page, and a setting opens Settings at its card.
- Commands such as **Settle**, **Pin**, **Snooze**, **Rename**, **Go to a file**, **Fork from here**, **Edit from your last message** and **Move to…** act on the agent you're looking at, and its name is next to them. A command that can't run now isn't in the list.
- Nothing in the palette stops or deletes an agent. Those stay in the agent's own menus.

**Conversations** comes last and shows up a moment after you type three letters or more. It lists the messages that hold your words, yours and the agents', with the words marked.

- Words match in any order, without case or accents. Put a phrase in quotes to find it as it is, such as `"fix the login"`.
- Press Enter to open the agent at that message. Settled agents count too, and sessions you started in a terminal.
- What a tool printed and what an agent thought aren't searched. To look through all of one conversation, open it and press ⌘F.
- Every connected device searches its own agents. A line under the list names the devices that couldn't answer, and says when a device is still reading conversations.

Each device keeps the messages it searches in a file of its own, `search.db`, with the passwords and tokens it recognizes masked. A deleted agent's messages leave it.

Esc, or ⌘K again, closes it and puts you back where you were.

## Check your plan usage
<!-- id: getting-started/usage -->

The usage meter in the title bar shows how much of each vendor's plan you've used, with the week as a lighter fill under the main bar. Click it for **Plan usage**.

- Each account lists its windows, such as the week, each with a bar, the percent used and when it resets.
- **By model** lists the limits an account keeps for one model, each with its own reset. Past four rows, **Show all** shows the rest and **Show less** folds them again.
- A reset less than a day away reads like "resets in 2h, 17:10". One further out gives the day and time, such as "resets Thu 02:00". Hover a reset for its full date.
- **Fullest context windows** lists the agents closest to filling their context.
- **Check usage now** reads usage again, and **Updated** says when it last did.

A window at 99% or more reads as used up. Only the account's own windows mark its agents as at the limit, not a model's. Cursor shows its month meters once a device turns Cursor usage on, and a link to its dashboard otherwise. A Local agent has no plan, so it has no meter; see [Local models](local-models.md).

## Use a banked Codex reset
<!-- id: getting-started/codex-resets -->

A banked reset is one Codex has given an account to use later. Using it starts that account's Codex limits over now, so its agents can carry on before the window resets on its own. **Plan usage** shows the count under the account, such as "2 resets banked".

1. Click the usage meter in the title bar for **Plan usage**.
2. Under the Codex account, click **Use reset**.
3. **Use a Codex reset?** says how many you have. Click **Use reset** to spend one, or **Cancel** to keep it.

A line under the account then says what came of it. A spent reset can't be undone. When no limit needs a reset, nothing is spent.

- Only the desktop app can use a reset. Phones show the count without the button, and agents, the dispatcher and linked devices can't spend one.
- Codex makes the request itself, with its own sign-in on the device that holds the login, the same way it reads the limits.
- **Use reset** shows once the device's maxd is new enough to spend one, for logins the Codex CLI holds itself.

Banked resets can expire. A line under the count says when the next one does, such as "Next expires Dec 14", or "Expires in 2 days" for your only one. It changes color when the next one expires within three days. Resets that never expire say so, such as "1 never expires". When Codex lists only some of them, the line says how many it gave dates for and leaves the rest out. Opening **Plan usage** asks each device for the dates unless it checked in the last 10 minutes, and each device checks again about once an hour and whenever its count changes. A device with an older maxd shows the count only.

## Use a Claude reset
<!-- id: getting-started/claude-resets -->

Claude's resets are on Claude's own Usage page. Click **Use a reset…** under the Claude account in **Plan usage**, or on the card of an agent at its limit, to open the page in your browser. Sign in there with the email the button shows when you hover it. You can use a reset at any time, also before you reach a limit.

When you come back to MaxHQ, it checks that account's usage, and again a minute later. Once the numbers show a refilled limit, the account says so, and agents that wait at the limit go on the way they do when it resets. An agent does that by itself only with **Continue after the limit** on or a message queued.

Claude Code tells no other program how many resets you have, so you can note yours:

1. Under the Claude account in **Plan usage**, click **I have a reset…**.
2. Click **Tonight** or **In a week**, or **Pick a date…** for another date, a time, or more than one reset.

The account then shows your note, such as "1 reset, until Thu 23:59". Click it to change or remove it. The device reminds you before a noted reset expires, as it does for Codex's; see [Devices](devices.md). The note goes away at its date. After a refill, MaxHQ asks once whether that used one of the resets you noted.

## See your agents by project
<!-- id: getting-started/projects -->
<!-- covers: view/projects shortcut/filter-the-agents shortcut/open-the-first-agent-the-filter-shows shortcut/clear-the-filter-then-leave-it shortcut/move-between-the-agents-on-an-agent-with-focus shortcut/open-the-agent-on-an-agent-with-focus -->

Pick **Projects** at the top of the sidebar to list your agents by project. A project is one repository, wherever it's checked out.

- **Needs you** at the top lists the agents waiting on an answer from you, the longest waiting first.
- Under each project sit its active agents. Idle agents over a day old fold into an **older** row.
- A project also shows **Pull requests** once a GitHub App reaches its repository and it has a pull request, open, merged or closed. On GitLab the entry reads **Merge requests**, and needs a device signed in to the project's host. A project shows **Notes** when it has notes.
- **Other places** under the projects holds the other folders agents ran in. **Add**, the folder with a plus, makes one a project of yours, and **Ignore**, the crossed-out eye, hides it.
- **Hidden projects** at the bottom holds the projects you hid.

Type in **Filter** (⌥⌘F) to narrow the list. Enter opens the first agent it shows, and Esc clears the filter, then leaves it. With an agent in focus, the Up and Down arrows move between agents and Enter opens one.

## How projects show up
<!-- id: getting-started/how-projects-appear -->

MaxHQ builds the project list from where you start agents, so you rarely add a project by hand.

- Checkouts of the same remote share one project, on every device. An agent in ~/code/example-app on your computer and one in the same repository on devbox both sit under it.
- A checkout with no remote is a project of its own, named by its device and folder.
- An agent started in a terminal shows up under its project as soon as it runs, or under **Other places** when that project isn't yours yet.

To start an agent in a folder MaxHQ doesn't know yet, pick **Use a local folder** in the New agent form. For a repository none of your devices has, pick **Clone a repository…** and paste its address; see [Clone a repository](projects.md#clone-a-repository).

Right-click a project, or click its **⋯** button, for **New agent**, **Pull requests** (**Merge requests** on GitLab), **New note**, **Copy to another device…**, **Hide project**, **Move to Other places** and **Project settings…**.

## See your devices
<!-- id: getting-started/devices -->
<!-- covers: view/devices -->

Pick **Devices** at the top of the sidebar to list your agents by where they run, with each device's connection.

The list starts with this computer, then each network, then each device, with its container workspaces under it. Click a device to open its page.

At the foot of the list:

- **Add device** connects another computer or server over ssh, such as devbox.
- **Refresh all** checks every device again.
- The update capsule shows only when updates wait, such as **Update 2 devices and 3 CLIs**, with **Update everything** next to it. Click the capsule to see this app's version and what each device gets. See [Updates](updates.md).

## Start maxd on this computer
<!-- id: getting-started/start-maxd -->

MaxHQ needs maxd running on your computer. When the app can't reach it, a notice says "Can't reach maxd on this Mac" and offers **Start maxd**. Windows says this PC there, and Linux this computer.

1. Click **Start maxd** in the notice.
2. Wait for your agents to show up in the sidebar.

This computer's own page can also start maxd, or uninstall it. To open it, pick **Devices** at the top of the sidebar and click this computer.

Starting maxd also starts it each time you log in, or sign in on Windows. It runs as a login item on a Mac, a task on Windows and a systemd user service on Linux.

## Open Settings
<!-- id: getting-started/settings -->
<!-- covers: view/settings shortcut/open-settings shortcut/show-keyboard-shortcuts -->

Click the gear at the right of the title bar, or press ⌘,, to open Settings.

Settings shows one group at a time. Click one in the left column:

- **General**: **Appearance**, **Updates**, **Tour and help**, **Keyboard** and **Memory**.
- **Chat**: the **Composer**, **Open in**, **Above the conversation**, **In the conversation**, **Sidebar** and **Dispatcher**.
- **Notifications**: alerts, sounds, the badge and the colors of what waits on you.
- **Actions and approvals**: how long what waits on you waits, and **Approvals**.
- **Accounts**: your Claude, Codex, Cursor, OpenRouter, GitHub and GitLab sign-ins on each device, and **Cursor usage**.
- **Devices**: each device's own settings, such as the mode new agents start in, on a tab for each part.
- **Phones**: the phones you paired, and the keys their pushes need.
- **Permissions**: what agents may do to each other, and access keys for outside tools.
- **Projects**: each project's defaults and skills.

**Skills**, **Scheduled tasks**, **Local models** and **Keyboard shortcuts** open as views of their own, under **More**.

Type in **Search settings**, or press ⌘F, to find a setting in any group. Click a match to go to the setting itself. **Settings** on a device's page opens that device's settings.

Press ⌘/ to see every keyboard shortcut. See [Settings](settings.md) for each group.

## Start your first agent
<!-- id: getting-started/first-agent -->
<!-- covers: view/tour-start-agent -->

Press ⌘N, or click **New agent** at the foot of the sidebar, to start an agent.

1. Pick the **Project**, and where it runs. With no project yet, pick **Clone a repository…** and paste an address, such as https://github.com/owner/name.
2. Pick the **Agent**, which is the account it uses, and a **Mode**.
3. Type a **First message**, such as "Add a dark mode toggle to example-app".
4. Click **Start agent**, or press ⌘Enter.

The agent's pane opens once it's up. When it asks something, it moves to **Needs you** and the bell counts it. See [Agents and the composer](agents-composer.md) for the rest.
