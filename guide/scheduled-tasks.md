<!--
SPDX-License-Identifier: MIT
Copyright (c) 2026 Max Boksem
-->

# Scheduled tasks

How to send a prompt to an agent once, on a schedule, from a webhook or on GitHub or GitLab events, how to start it only when there's work, and how to check what each task did.

## Make a scheduled task
<!-- id: scheduled-tasks/new -->
<!-- covers: view/tour-task settings/scheduled-tasks -->

A scheduled task sends a prompt to an agent each time it runs. Its device runs it, so a task on another device runs whether your computer is on or not. Click New task in Settings › Scheduled tasks.

1. Open Settings and pick Scheduled tasks.
2. Click New task.
3. Give it a Name, and write the Prompt: what the agent should do each time.
4. Under When it runs, pick how it starts in Runs.
5. Under Where it goes, pick the agent and the device.
6. Click Make task.

A new agent for a task never starts in Full access because its device does. It starts in Auto, or in the next mode down for an agent without Auto, until you pick a Mode yourself.

With more than one device, the row at the top picks the device whose tasks show, and a new task starts out on that device. Each task shows its next and last run. A switch turns one on or off, and Edit opens it again. Delete removes a task with its runs and requests.

## Run a task once, such as tonight at 18:00
<!-- id: scheduled-tasks/once -->
<!-- covers: settings/scheduled-tasks -->

Leave Runs on On a timer, click Once and pick the Date and Time. The line under them says when that is, such as "Runs once on Thursday at 18:00".

1. Start a task with New task, or open one with Edit.
2. Under When it runs, keep Runs on On a timer and click Once.
3. Pick the Date and the Time.
4. Click Make task.

You can also ask the dispatcher or an agent, such as "do this once at 18:00" or "tomorrow at 9". An agent's task waits for your approval, as any task it makes does. One you approve after its time runs at once, as a late one.

- After its run the task stays in the list as Done, with its run in History. It never runs again by itself, also after a restart or when the clock changes.
- To run it again, click Run now, or click Set again and pick another time.
- When its device is asleep or off at that time, the task runs as soon as the device is back, and its row says how late, such as "Ran 5 min ago, 3 h late". The agent reads that too. After 12 hours the task counts as Missed and doesn't run.
- A time the clock skips when summer time starts can't be picked. A time that comes twice when it ends means the first one.
- A device whose maxd is too old can't run a task once. The editor says so, and Make task stays off until you update it. An older MaxHQ app or phone doesn't list these tasks.

## Repeat a task every few minutes or at set times
<!-- id: scheduled-tasks/schedule -->
<!-- covers: settings/scheduled-tasks -->

Leave Runs on On a timer and click Repeat. Every few minutes repeats after a number of minutes, and At set times runs at a time of day on the days you pick.

1. Open the task with Edit, or start one with New task.
2. Under When it runs, click Repeat, then Every few minutes or At set times.
3. For Every few minutes, fill in the minutes. For At set times, fill in the Time and pick the Days. No days picked runs it every day. The time is in the device's time zone, which the editor names.
4. Click Save task.

The task's row shows its next run. To run it once right now, click Run now. A run at a set time that's more than 10 minutes late is missed, and the next one comes as planned.

## Start the agent only when there's work
<!-- id: scheduled-tasks/check -->
<!-- covers: settings/scheduled-tasks -->

Turn on Check for work first in a timer task's editor and write a command. The task's device runs it each time, and starts the agent only when it finds something, which saves a whole turn when there's nothing to do.

1. Open the task with Edit, or start one on a timer with New task.
2. Under Before it runs, turn on Check for work first.
3. Fill in the Command, such as `gh pr list --search "review-requested:@me" | grep .`
4. Keep Stop it after, minutes at 5, or pick 1 to 60.
5. Click Save task.

How the command ends decides what happens:

- Exit 0 starts the agent. What the command printed goes after your prompt, marked as data and not as instructions: its last 100 lines, 24 KB at most, with secrets masked.
- Exit 1 means there's nothing to do. No agent starts and nothing alerts you.
- Any other exit fails the run, and so does a command that takes too long or that your shell can't read, such as one with a quote you didn't close. The task's row says Failed, and History says why.

Those are the exits `grep`, `test` and `jq -e` already use, so a command can end in one of them. `git diff --quiet` answers the other way around: use `git status --porcelain | grep .` instead. Many programs also exit 1 when they break, so look at the last line History shows for quiet checks once in a while.

- The command runs as you, in your own shell with your startup files, in the folder the agent works in, and always in a shell of its own. It has no terminal, so a command that asks for a password fails.
- It should only look, since a restart of maxd can run it again. Pausing, changing or deleting the task stops it, with everything it started.
- Checks in a row that find nothing are one line in the task's row and its History, such as "Checked 12 times since 09:00, nothing to do".
- Run now runs the check too, so you can try it.
- The agent must be on the device the task lives on, and not in a container.
- When an agent or the dispatcher proposes a check, you read the exact command before it can run, on the agent's card or in the dispatcher's plan.
- Your approval is for that command in that folder. When either changes, however it happened, the task turns off and waits for you again, and a run that was waiting fails instead. A script the command names isn't part of that: it runs as it is then, so an agent that works in the folder can change what it does.
- A phone can approve a command only with Let this phone do everything on.

## Start a task from a webhook
<!-- id: scheduled-tasks/webhook -->
<!-- covers: settings/scheduled-tasks -->

Set Runs to Webhook to start the task when a program sends a request to its URL. The URL shows once, after you save, so copy it then.

1. Set Runs to Webhook and keep Take requests on.
2. To check who sent it, turn on Check a signature and fill in the Signature header, Encoding, Prefix and Signing secret. Until the secret is set, the webhook refuses every request.
3. Turn on "Hold requests up to 24 hours while the target device is offline" if requests may come while it's away.
4. Click Make task, then Copy URL in the window that follows.

Placeholders such as {{body.action}} in the prompt take the request's values. Turning Take requests off turns requests away.

## Get a new webhook URL
<!-- id: scheduled-tasks/rotate -->
<!-- covers: settings/scheduled-tasks -->

Click Rotate URL on a webhook task's row in Settings › Scheduled tasks to replace its URL. The current URL stops working at once.

1. Open Settings › Scheduled tasks.
2. Find the webhook task and click Rotate URL.
3. Confirm, then copy the new URL from the window that shows it.

MaxHQ shows each URL only once. If you lose it, rotate again and give the sender the new one.

## Reach webhooks from outside the device
<!-- id: scheduled-tasks/webhook-address -->

By default only programs on the device reach its webhooks. Pick Tailscale Funnel or Your own address in the device's Webhook address row to let other senders in.

1. Open Settings › Scheduled tasks, pick the device at the top, and find its Webhook address row.
2. In Reached, pick This device only, Tailscale Funnel or Your own address.
3. For Tailscale Funnel, confirm with Use Funnel. maxd adds one path per webhook that's on, and anyone with a URL can reach it.
4. For Your own address, paste an https address of a tunnel or proxy that points at the device's webhook port. maxd can't check it for you.

Tailscale is optional. Your own address works without it.

## Filter the requests a webhook takes
<!-- id: scheduled-tasks/requests -->
<!-- covers: settings/scheduled-tasks -->

Requests it takes, in a webhook task's editor, decides which requests run the task. Every request runs it until you add a filter.

- Filters: click Add filter, name a field, and pick a test such as equals or starts with. All filters must match.
- Replay key: a placeholder such as {{headers.x-github-delivery}}. A request whose key MaxHQ saw in the last 7 days doesn't run, and History lists it as Duplicate. A run that fails lets the same key run again.
- Coalesce key: requests whose key fills in the same, such as {{body.pull_request.number}}, wait for one run, and the prompt gets each of them. A key with no placeholder, such as all, puts every request in one window. A request without the key's field runs on its own.
- Coalesce window, seconds: how long the window stays open, 120 by default, from 10 to 3600. It counts from the first request.
- Restart the window with each request: counts from the last request instead, up to Longest wait, seconds after the first, 7200 by default and 24 hours at most.
- A task holds up to 20 open windows. Past that, a new key's request shows as Queue full and doesn't run.
- Skip requests older than, minutes, and Runs a day cap stale requests and daily runs.

Fields in the prompt lists each placeholder the prompt uses, marked Free text, Structural or Structural parts. Numbers, logins, actions and addresses fill in as they are. Free text, such as a title or a comment, comes from whoever wrote it, so it fills in empty until you tick it. A ticked one fills in between `<webhook-data-…>` tags, with a note that it's untrusted data.

A webhook made before this list fills in every field, and says "This prompt fills in every field of a request". Use the safe default turns that into the list, with free text left out.

## Run a task on GitHub events
<!-- id: scheduled-tasks/github -->
<!-- covers: settings/scheduled-tasks -->

Set Runs to GitHub events to start a task when something happens in a repo, such as a new pull request. The repo must be in the GitHub App first.

1. Add the repo to the GitHub App in Settings › Accounts › GitHub.
2. In the task's editor, set Runs to GitHub events.
3. Pick the Repository and tick the Events.
4. Keep "Only for the repo's owners, members and collaborators" on, so outsiders can't run it.
5. Click Make task.

The row says whether events come instantly through a webhook or the device checks every minute. Requests it takes works here too.

## Run a task on GitLab events
<!-- id: scheduled-tasks/gitlab -->
<!-- covers: settings/scheduled-tasks -->

Set Runs to GitLab events to start a task when something happens in a GitLab project, such as a new merge request or a failed pipeline. The device the task lives on must be signed in to the project's GitLab, in Settings under Accounts.

1. In the task's editor, set Runs to GitLab events.
2. Pick the GitLab project and tick the Events: Pushes, Merge requests, Comments, Issues, Pipelines, Tags and Releases.
3. Keep "Only for the project's Developers, Maintainers and Owners" on, so outsiders can't run it.
4. Click Make task.

- When the device's webhooks take requests from elsewhere and its sign-in there may do more than read, maxd makes a webhook on the project, and events come at once. GitLab lets a Maintainer manage a project's webhooks. maxd removes the webhook when the last task on the project goes.
- GitLab 19.1 and later sign each delivery, and maxd checks the signature. An older GitLab sends a secret token instead, which maxd checks.
- Otherwise the device checks GitLab every 2 minutes, as the GitLab card on its Network tab sets. A sign-in that only reads, or glab's login, can't make the webhook, and the editor says so.
- A pipeline runs the task each time its status changes. Add a filter on body.object_attributes.status, such as equals failed, for the ones you want.
- GitLab has no match for GitHub's forks, stars, collaborators or wiki edits. Reviews come as a merge request's approved action, and review comments as Comments.

## Choose where a task's agent runs
<!-- id: scheduled-tasks/where -->
<!-- covers: settings/scheduled-tasks -->

Where it goes, in the task's editor, picks the agent that gets the prompt and the device that runs the task. Sends to picks the agent and Lives on picks the device.

1. In Sends to, pick A new agent, started for each run, or an agent you already have.
2. For A new agent, set it up in the agent pickers that appear, as you would for any new agent.
3. In Lives on, pick the device that runs the task. You can't change it after saving.

For an agent you already have, tick Start a fresh session each run to give each run a clean context. Each run then starts the agent on a new session in the same place, with the same model and mode, and the prompt is its first message. A run that finds the agent busy waits for its turn to end. The conversation keeps what came before, and a line reads "New session, for a scheduled task's run" where each one starts. When the task's device or the agent's runs a maxd too old for it, the editor says so and the box stays off.

An agent that a task sends to shows the task under Automations in its header, with Run now and an on/off switch.

## See what a task did
<!-- id: scheduled-tasks/history -->
<!-- covers: settings/scheduled-tasks -->

Click History on a task's row to see its runs and, for webhooks, every request it got. Each run says whether it ran, failed, stopped, was missed or found nothing to do.

1. Open Settings › Scheduled tasks.
2. Click History on the task.
3. Read the Runs tab, and the Deliveries tab for a webhook or GitHub task. Click Refresh for the newest.

A delivery that didn't run says why: Duplicate, Coalesced, Queue full, Bad signature, Task paused or Rate limited.

## Approve a task an agent made
<!-- id: scheduled-tasks/approve -->
<!-- covers: settings/scheduled-tasks -->

A task an agent makes, turns on or changes stays off until you approve it. Its row says "Waits for your approval".

1. Open Settings › Scheduled tasks.
2. Find the task marked Waits for your approval and read its Prompt and When it runs with Edit. A command it runs first shows in its row, after Checks first and the folder it runs in.
3. Turn it on, or click Save task, to approve it. Leave it off, or Delete it, to refuse.
