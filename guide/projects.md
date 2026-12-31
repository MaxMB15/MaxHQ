<!--
SPDX-License-Identifier: MIT
Copyright (c) 2026 Max Boksem
-->

# Projects and workspaces

How MaxHQ groups agents by project, how to add a project, clone one from its address and change its settings, how to give an agent a git worktree of its own, how workspaces run agents in containers on a Linux device, and where a project's pull requests show.

## Add a project

<!-- id: projects/add -->
<!-- covers: view/projects tool/add_project -->

A project is a repository, and checkouts of the same repository on other devices join that project. The sidebar lists yours: the ones you started an agent in from MaxHQ, and the ones you added.

1. Press `⌘N`, or click New agent in the sidebar.
2. In Project, choose Use a local folder. It works on any connected device.
3. Pick the Device, then type the path in Folder, such as ~/code/example-app, or click Browse….
4. Click Start agent, or press `⌘⏎`.

From then on the project shows under Projects in the sidebar. To add one without starting an agent, open Settings, then Projects, click Add… and pick its folder. For a repository none of your devices has yet, see [Clone a repository](#clone-a-repository).

An agent you ask to make or open a project adds it for you, with **Add a project to the sidebar**. MaxHQ also notices a repository an agent makes next to your other projects, such as with git init or git clone. The project says "Added by" and the agent's name for a week: click Keep, or Remove to take it out. Neither touches the folder.

An agent you start yourself in a terminal shows up too. When its folder isn't in a project of yours, it's under Other places.

How MaxHQ tells projects apart:

- A git checkout belongs to the project of its origin remote, or its first remote when it has no origin.
- The SSH and HTTPS addresses of one repository count as the same, so git@github.com:owner/repo.git and https://github.com/owner/repo share a project, on every device.
- The project is named after the last part of the remote's address, in lower case, such as repo.
- A checkout with no remote, or whose remote is a folder on disk, is a project of its own on that device, named after its folder.
- A folder outside any git checkout is a project of its own too.
- A git worktree, and a folder inside a checkout, belong to the project of the main checkout.
- A temporary or cache folder, such as one in /tmp, is in no project, unless it's a checkout of a repository with a remote.

A project can't be renamed.

## Clone a repository

<!-- id: projects/clone -->
<!-- covers: settings/projects -->

MaxHQ can clone a repository that none of your devices has yet onto the device you pick, and start an agent in it.

1. Press `⌘N`, and in Project choose Clone a repository…. The command palette has it too, and Settings has Clone… under Projects.
2. In Repository, paste its address, such as https://github.com/owner/name or git@github.com:owner/name.git, or type owner/name for one on GitHub. The address of a page works too, such as a pull request's or a file's. As you type, it suggests the repositories your GitHub App reaches and your projects on other devices.
3. Pick the Device. A device whose maxd is too old is grayed out.
4. Check Goes in and Folder name. Goes in starts as the device's Folder for new checkouts, else the folder most of your projects there are in. MaxHQ never clones over a folder with files in it.
5. Click Clone, then fill in the rest of the form. Start agent works once the clone is done.

The line at the top says how far git is, and Stop ends it. It keeps going if you close the form, and Settings lists it under Projects until it's done. Then the project is yours, and shows in the sidebar with its first agent.

When a clone fails, the line says why, and Retry runs it again:

- No sign-in: the device's own git gets the code, so sign in there. Copy the command it shows, such as `gh auth login`, and run it in a terminal on that device. Most servers say the same for a repository that isn't there, so check the address too.
- SSH doesn't trust the server: connect to it once from a terminal on that device and check its key, or use the https address.
- No connection, or a full disk: Retry once that's fixed.

Nothing is left on the disk after a clone that failed or that you stopped. Remove takes it off the list, and in the form it brings the address back so you can change it.

What's safe about it, for a repository you don't know:

- MaxHQ takes https and ssh addresses only, and refuses one that would run a program or read a folder on the device.
- Cloning runs nothing: no hooks, no submodules, and no filters from your git settings except Git LFS, which gets its large files when the device has it.
- A password or token in an address is left out before it goes to the device, so it isn't kept in the checkout.
- An agent is another matter. One you start there reads the repository's files, instructions and settings, so start one only in code you trust.

A phone can clone a repository in its New agent form too, once the Mac lets it do everything on that device. An agent can't ask MaxHQ to clone one: it runs git itself, with your approval as for any command.

## Find a project in the sidebar

<!-- id: projects/sidebar -->
<!-- covers: view/projects -->

The switch at the top of the sidebar reads Projects and Devices. Projects lists each project with its active agents, and older idle agents fold into an "older" row.

- The + on a project's row opens New agent in that project.
- ⋯ (More), or a right-click on the project, opens its menu: New agent, Pull requests (Merge requests on GitLab), New note, Copy to another device…, Hide project, Move to Other places and Project settings…. Pull requests shows while a device can read the project's, and New note while a device can take one.
- Hide project takes the project out of the sidebar. It still shows while one of its agents works, needs you, has news or hit an error.
- To bring a hidden project back, open Hidden projects under the groups and click Show project.
- Other places, under the groups, holds the other folders agents ran in, such as a script's or a repository you opened once in a terminal. Open it to see them with their agents. Add, the folder with a plus, makes one a project of yours, and Ignore, the crossed-out eye, hides it, even while an agent there works. Temporary folders are one entry.
- An agent in Other places that waits on you still shows under Needs you and counts on the app's badge. One that only finished doesn't.
- Move to Other places takes a project out of yours again. Starting an agent in it brings it back.

## Follow a project's workflow runs

<!-- id: projects/workflows -->
<!-- covers: view/projects -->

A workflow runs work in steps, such as a build pipeline or an agent that starts other agents. When a run writes its progress the way MaxHQ reads it, MaxHQ draws it under its project. MaxHQ never runs a workflow itself.

- Under a project in the sidebar, a Workflows row counts its runs and folds open to list them. Each run shows how far it got, such as 11/18, or how long ago it ended. A project with no runs has no such row.
- A run that hasn't finished shows Stopped once the agents that led it stopped, ended, failed or were deleted and nothing changed in it since. A run that goes on without its agents, such as one a script moves, shows No updates since its last change once it hasn't changed for the time set under Workflow runs in the device's Alerts card. Either one goes back to running as soon as its agents work on it again.
- An agent running a workflow carries a chip with its progress on its sidebar row, such as "11/18", with the names on hover, and one that names the workflow too in its header, such as "pipeline 11/18".
- In the agent's view, the Sub-agents and Workflow tabs slide out from the side. Open canvas puts the run in a pane of its own, where Show the run as picks Graph or Timeline, and Show possible loops marks steps that can repeat.
- Right-click the Workflows row for Collapse all and Expand all. Right-click a run for Stop run… and Copy run ID.

A workflow describes itself in a file under .maxhq/workflows in the project, or in a folder directly under it, such as a tool cloned into the project. Without one, MaxHQ shows an agent and its sub-agents as a run of its own.

maxd follows the runs in agents' folders and in open projects. It checks them every second and looks for new ones every 30 seconds. A run quiet for 6 hours rests, and is then checked every 30 seconds only. On a phone, a project's menu has Workflows, with each run's steps.

## Open a project's settings

<!-- id: projects/settings -->
<!-- covers: settings/project -->

A project's settings open from its menu in the sidebar: click ⋯ on the project, then Project settings…. They also show under Projects in Settings.

- General holds Workspaces, the project's containers on devices with Incus, with New workspace and Copy to another device….
- Each device that has the project in a folder gets a "Commands on {device}" part, with the commands you run from an agent's header.
- A device with a priority list turned on gets a "Priority list on {device}" part: the device's list, one of the project's own, or none. It saves as you change it. See [Use up one subscription before another](agents-composer.md#use-up-one-subscription-before-another).
- Below that, each device that hosts workspaces for the project gets an "On {device}" part, kept on the device. Change a field, then click Save.
- The devices that have the project in a folder get a "Worktrees on {device}" part too, with a Save of its own.
- The same devices get a "Files saved for rewinding on {device}" part, with a switch that saves as you click it.
- Skills holds the project's own skills.

A device keeps a project's settings once it hosts workspaces. A device whose maxd is too old says to update it first.

## Settings a project keeps on each device

<!-- id: projects/device-settings -->
<!-- covers: settings/project -->

Each "On {device}" part of a project's General tab changes how that device treats the project's agents and containers.

- Resume after a restart: when the device or a container restarts, busy agents carry on with a message naming what got cut off. Off leaves them paused.
- Ports never offered: ports MaxHQ never offers to forward, such as 9229, 35729. See [Ports and forwards](ports.md).
- Auto-settle after: days with no activity before an agent here settles. Empty uses the device's value, and 0 never settles.
- Settle an agent when its PR merges: off leaves it in the inbox.
- Give agents the workflow's variables: Claude agents can get the variables the project's workflow names, once you allow it on the card the agent shows.
- Memory per container: a soft limit in GiB. Empty uses the host's.
- Commit author: the Name and Email on commits agents make in the project's containers. GitHub still shows the App as the pusher.

## Save commands to run with a click

<!-- id: projects/commands -->
<!-- covers: settings/project -->

A project can keep the commands you run often, such as Dev, Test and Build. Each device keeps its own list, and an agent has the list of the device it runs on.

1. Open the project's settings and find Commands on {device}. The ⋯ menu in an agent's header goes there too: it has Add commands… while there are none. The part shows for a device that has the project in a folder.
2. Under Found for this project, MaxHQ lists what the folder's files offer: scripts in package.json, a Cargo.toml, a Makefile and a justfile, and the commands you keep for the project on your other devices. Each shows the command and the text it runs. Read it first, since a cloned repository can hold anything. An offer says so when it can run more than its text: a long text is cut, and what make and just run also depends on other files and variables. A name with two rules in one file isn't offered. Add puts it in the list.
3. Or click Add a command and type its Name and what it runs, on one line.
4. Turn on Keeps running for a dev server or a watcher. The Run button then shows its name while it runs.
5. To give it a key, click No key and press the keys. A key the app already uses says what for, and the app's own use comes first.
6. Click Save. Nothing is kept or run before that.

A list holds up to 20. The arrows change the order, and the cross takes a command out.

Run them from any of these:

- Run ▾ in the agent's header, beside Open in. In a narrow pane it's in the ⋯ menu, as Run a command.
- The command palette, such as "Run Test in example-app", for the agent you're looking at.
- The command's key, for the agent you're looking at.

What happens then:

- It runs as you in the agent's folder, in a shell of its own, as a command typed after !! does. An agent in a worktree runs it there and not in the main checkout.
- Its terminal shows as a tab with the command's name in the panel under the agent. The agent doesn't see what it prints. Select text in the tab and click Send to agent to share some.
- A folder runs each command once. When it runs already, also for another agent in the same folder or because you typed it after !, Run shows that terminal instead of starting a second one. A server the agent started itself isn't counted.
- While it runs, Run ▾ has Stop and Run again under it. Run again stops it first. One that ignores Stop gets Force stop.
- Once it ends, the menu shows how, such as "exit 1", and the next run takes its tab.

A command that comes with a repository is only an offer until you save it, and no agent can change the list or run from it. Containers have no commands yet, as they have no terminals. A device whose maxd is too old says to update it first.

## Give an agent a git worktree of its own

<!-- id: projects/worktrees -->

Two agents in the same folder trip over each other's changes. An agent in its own worktree gets another folder of the same repository, on a branch of its own. It shows in the same project.

1. Open New agent and pick a project's folder under Runs on, or Use a local folder. A container has no switch, since each agent there works on its own branch already.
2. Turn on In its own worktree. It shows for a folder in a git checkout. It's grayed out while the device's maxd is too old.
3. In Branch, type a name for a new branch or pick one the repository has. Left empty, MaxHQ names a new maxhq/ branch. Git allows a branch in one folder at a time.
4. In Starts from, type a branch, a tag or a commit for the new branch to start from. Left empty, it starts from the branch the checkout left, which the field shows once MaxHQ knows it. A branch that's there already is used as it is. One that only the remote has and that this checkout never fetched starts as a new branch under its name, so fetch it first, or type it with the remote in front under Starts from, such as origin/fix-login.
5. Click Start agent.

MaxHQ fetches the branch a new worktree starts from first, only that one, so the agent starts from the remote's newest commit. What it starts from then depends on where your own copy of that branch stands:

- It's the same as the remote's or behind it: the worktree starts from the remote's newest commit. Your own branch stays where it is.
- It has commits you haven't pushed, also when the remote has new ones too: the worktree starts from your branch, so your work is in it. The conversation says how many commits each side has that the other doesn't. To start from the remote's instead, type origin/main under Starts from.
- You typed a commit, a tag or a branch the remote doesn't have, or there's no remote: it starts there, and nothing is fetched.
- The remote doesn't answer within 8 seconds, or it asks for a password: the worktree starts from what was fetched last, and the conversation says so and why.

The fetch uses the sign-ins git has on that device and never asks for one. A repository whose own git settings say how to fetch, such as one with a core.sshCommand of its own, isn't fetched, since an agent can write those settings. Set it in your own git config instead. To turn the fetch off, see [Devices and links](devices.md#worktrees-where-they-go-and-when-theyre-removed).

The form says where the worktree goes and which files come along. Files git ignores stay behind, except env files, until you change that in the project's settings.

When the repository's own git settings name programs that git would run, MaxHQ asks first with "Making the worktree can run programs" and lists those settings. They'd run as you, outside the agent's sandbox, and an agent can write them. Start anyway goes on, and it asks again only when one of them changes. Cancel starts nothing.

The agent's header shows the worktree's folder and branch. Point at the folder to see its full path and the checkout it was made from. A fork of the agent works in the same worktree, and Runs on lists it last, marked Worktree, to start another agent there.

Deleting the agent leaves its worktree, and from then on that goes only when you say so. Tick Delete its worktree too to take it along. It goes only when everything in it is committed and pushed and nothing else uses it, and its branch stays. MaxHQ keeps it for some days, so you can still bring it back in the device's settings. When it can't go, the sidebar says why and where it is.

A scheduled task can't start an agent in a worktree. The phone can, see [Phones](phones.md).

## Set up a project's new worktrees

<!-- id: projects/worktree-settings -->
<!-- covers: settings/project -->

Worktrees on {device}, on the General tab of a project's settings, says what each new worktree of the project gets on that device. It shows for a device that has the project in a folder in a git checkout.

- Ignored files that come along: the kinds of file git ignores that are copied in, one on each line. The default is .env, .env.*, .envrc and .dev.vars. * stands for anything in a name, so *.pem is any file that ends that way. A line with a / is a path from the top of the repository. Empty copies none.
- Take them along when an agent moves: sends those same files to another of your devices when an agent moves there and its work goes along. They often hold keys and passwords, which are then on both devices, so it's off unless you turn it on. They're never put in git.
- Setup command: runs once at the top of each new worktree before its agent starts, such as `pnpm install`. It runs as you, outside the agent's sandbox.
- Reset to default puts them all back. Click Save to keep a change.

While the setup command runs, the line above the composer names it, and messages you send wait. Show output goes to its output in the conversation. Start now lets the agent go ahead, and the command keeps running. When the command fails, the agent starts anyway and the line says so until you dismiss it. It doesn't run for an agent whose work came along from another device. That agent hears so, and can run it itself.

Where a device keeps its worktrees, and whether settling an agent removes its own, is in the device's settings. See [Devices and links](devices.md).

## Save the files of a large project around turns

<!-- id: projects/saved-files -->
<!-- covers: settings/project -->

A device copies what changed in an agent's checkout before and after each turn, for checkouts with up to as many files as its Largest checkout setting says, 50,000 by default. For a project with more, turn on Save this project whatever its size, under Files saved for rewinding on {device} on the General tab of the project's settings. The first copy of a large project can take minutes and runs in the background. Turns that end before it's done have no copy from before them.

The switch is grayed out while Save files around each turn is off in the device's settings. What's copied, where it is and how to delete it is in [Devices and links](devices.md).

## Review the commands agents may run

<!-- id: projects/allowed-commands -->
<!-- covers: settings/project -->

Allowed commands lists the commands you answered "Always allow" for. Agents in the project run them on that device without asking, except in Plan mode.

1. Open the project's settings and find Allowed commands under Permissions in "On {device}".
2. Read each rule. A rule covers a command and its subcommand, so "git show" covers any git show. One marked Exact covers only that line.
3. Click Copy command to copy a rule, or Remove to drop it. The agent asks again the next time it runs that command.

The list fills from your answers on approval cards. It reads "None yet." until you answer one with Always allow.

Hooks, CI and task files, below it, lists the kinds of file, such as Git hooks, that agents here change without asking because you ticked Remember for this project on their card. Turn off makes the next change ask again. See [Permissions](permissions.md).

## Make a workspace container

<!-- id: projects/new-workspace -->

A workspace is an Incus container on a Linux device that holds a clone of the project. Agents you start in it run inside the container. Each one asks you once before it uses the project's notes, since the notes are shared outside the container. See [Permissions](permissions.md).

The project's remote can be on GitHub, which the device's GitHub App reaches, or on a GitLab the device is signed in to or has a token for. A GitLab project's container gets a token for that project alone, never your own sign-in. See the GitLab containers card in [Settings](settings.md).

1. Open the project's settings and click New workspace under Workspaces. A device's page has the same button under "Workspaces on {device}".
2. Pick the Project and the Device. Only devices with Incus can host one.
3. Change the Container name if you like. Use lower-case letters, digits and hyphens.
4. Tick Start at boot to start the container whenever the device boots.
5. Click Create.

The steps show as they run. It keeps going on the device if you close this. When it says the workspace is ready, pick it under Runs on in the New agent form.

## Start, stop or delete a workspace

<!-- id: projects/workspace-card -->

Each workspace has a card under Workspaces in the project's settings and on its device's page, with its state, guest, egress check, unsaved work and path.

- Start and Stop run the container. Stop asks first while agents work in it or it holds work that isn't saved elsewhere. While the device is offline, the card says to connect first.
- Delete removes the container. When it holds work that isn't pushed, the card names it and asks for Discard and delete. Keep it backs out.
- Snapshots lists its snapshots. Restore as new makes another workspace from one and changes nothing that's there. Roll back returns the container to one, and over unsaved work it says what you'd lose and asks for Discard and roll back.
- The card's More menu opens the container in Cursor or VS Code over SSH. The first time, MaxHQ asks to add one line to your SSH config: choose Let MaxHQ add the line or I'll add it myself.

## Choose the network and storage pool for workspaces

<!-- id: projects/pools-networks -->
<!-- covers: settings/device/workspaces -->

The Incus network and storage pool new workspaces use are set per device, in the New workspaces card on the Resources tab of its settings.

1. Switch the sidebar to Devices and click the Linux device.
2. Find the New workspaces card.
3. Pick the Network new workspaces join. Pick one with a guard that keeps containers off your network.
4. Pick the Storage pool they live on.

The card shows only on a device with Incus. Workspaces you already made keep their network and pool. See [Devices and links](devices.md).

## Copy a project to another device

<!-- id: projects/copy -->

Copy to another device… clones the project onto a second device, into a container or a folder, and can bring the files git ignores, such as env files.

1. Click ⋯ on the project, then Copy to another device….
2. Pick the Project, From and To devices.
3. Under Copy into, pick a container, then a Container name, or a folder, then the Parent folder and Folder name.
4. Under Ignored files to copy, tick the files git ignores that should come along, or pick None or All. Env files start ticked.
5. Click Copy.

It keeps going if you close this. A copy over 100 MB says it takes a while, and the end lists any files that weren't copied.

## Review a project's pull requests

<!-- id: projects/pulls -->
<!-- covers: view/pulls -->

A project's pull requests open from the Pull requests entry at the top of its group in the sidebar, which counts how many are ready to merge. It shows once a GitHub App reaches the project's repository and the project has a pull request, open, merged or closed. It also stays after a read fails, so the page can say why. Until then, Pull requests in the project's menu opens the same page.

1. Click Pull requests under the project, or choose Pull requests from its ⋯ menu.
2. Pick Open or Closed, and change the order with Sort:.
3. Click a row to read it. The tabs are Summary, Files, Checks and Conversation.
4. On Summary, read how the Checks, Reviews and Conflicts stand, then click Approve, or pick a Merge method and click Merge.
5. Click an agent's name in a row to go to the agent linked to it, and Back to return.

With nothing against it, one click merges. When a check failed or still runs, or a reviewer asked for changes, Merge names that and asks first. When only checks stand in the way and the repository lets a merge wait for them, the button reads Merge these commits when checks pass: the forge then merges it by itself, Summary says so, and Turn off stops it. Merge now instead is in the menu beside it.

That yes is meant for the commits you saw. While a pull request waits, MaxHQ looks at it about every 10 seconds, and when new commits arrive it turns merging off, says so on Summary and in the bell, and alerts you under Approvals. Turn it on again once you've seen them. GitHub by itself would go on and merge what anyone with write access pushes, your agents included, and GitLab turns it off by itself. The device that holds your sign-in does the looking, so it has to be on. If every check on the new commits passes between two looks, or that device is asleep, GitHub may merge them first, and MaxHQ tells you that too.

On Checks, Re-run failed runs every failed check again, and the arrow on a row runs that one. MaxHQ can run GitHub Actions and GitLab jobs again, not another service's checks. On GitHub this needs Actions set to Read and write on your GitHub App.

Add to message on a failed check or a comment puts it in the message of the agent linked to the pull request, as a pill. Click the pill to read it, and Edit as text to change it. Nothing goes to the agent until you send the message.

A pull request stays beside the agent or the page you opened it from. Drag its left edge to make it wider. Double-click the edge for the default width.

On Conversation, Reply answers a thread on a line, and Resolve folds it once it's done. Open again brings it back. For the rest of the conversation, click Comment or review under the tabs, write, and click Send.

To review, open Files, click a line number or drag across several, write your comment and click Comment. Your comments wait on this Mac until you click Finish the review, pick Comment, Approve or Request changes, and click Send. They then go out together under your name. GitHub doesn't let you approve or ask for changes on your own pull request, and GitLab takes a request for changes only from a reviewer.

On GitLab the comments of a review go out together, after its approval or request for changes. If GitLab stops answering in between, MaxHQ says what went out and keeps the rest, and Send sends only what's missing. If it couldn't tell what went out, look on GitLab before you send again: the device remembers what it sent only until its maxd restarts. If you have draft comments of your own there, publish or delete them first, since GitLab would publish them along.

The phone does all of this too, from Pull requests under More, except comments on lines, which you write on the desktop. There, Merge always asks first, and an alert about new commits opens the pull request.

All of this needs your GitHub sign-in in Settings. Without it, click Reply on GitHub or Open on GitHub. MaxHQ gives agents no tool for any of it. See [Settings](settings.md).

A project on GitLab has Merge requests in the same place, once a device with the project is signed in to its GitLab host under Settings, GitLab. They read in GitLab's words: !12 for merge request 12, a check for each job of its pipeline, Reply on GitLab and Open on GitLab. Merge offers Create a merge commit or Squash and merge, as the project allows. Merging and approving go through a device signed in to that host, and a sign-in that's Read only hides Merge and Approve. Whether you may approve your own merge request is the project's setting on GitLab.

## Link a pull request to an agent

<!-- id: projects/link-pr -->
<!-- covers: view/pulls -->

An agent's pull requests show as chips in its header and in its sidebar row. Click one to read the PR beside the conversation.

- To link one by hand, open the header's menu and choose Link a pull request, then type the number, such as 142, and click Link.
- A chip's menu has Open on GitHub, a message to the agent about the PR, Unlink and Link another PR.
- In a narrow header the first chip stays and the rest fold into +N. A chip with no room at all is left out, and the More menu still has what it does.
- An agent in a GitLab project links merge requests: its menu says Link a merge request, the chips show !12, and their menu has Open on GitLab and Link another MR.

With Settle an agent when its PR merges on in the project's settings, the agent settles once its linked PR merges.

MaxHQ also links a pull request to an agent by itself, in a repository on GitHub. It does this for agents, not their sub-agents:

- When the agent runs gh pr create in its project's repository and the output gives the new PR's address.
- When an open PR's branch, in the repository itself rather than a fork, is the branch the agent works on. A push alone links nothing until the PR is open.

MaxHQ looks for these while the agent is active, or settled less than 24 hours ago, and reads the repository's open pull requests every 2 minutes. It reads them with the GitHub App where the App reaches the repository, and with the device's own gh sign-in otherwise. A PR you unlink stays unlinked.

In a GitLab project it does the same with glab mr create and the merge request's source branch, and reads with the device's sign-in to the host. How often is in the GitLab card on the Network tab of its settings.
