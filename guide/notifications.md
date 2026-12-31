<!--
SPDX-License-Identifier: MIT
Copyright (c) 2026 Max Boksem
-->

# Notifications

How MaxHQ tells you an agent needs you: the bell in the title bar, alerts from your system, sounds, the badge on the app's icon, and pushes to your phones.

## See what needs you with the bell

<!-- id: notifications/bell -->

The bell in the title bar counts what's under Now, as the badge on MaxHQ's icon does: the agents that need you, and the ones that finished or failed. Click it to see them, and the notifications before them. The first one has the focus, and `↑` and `↓` move between them.

- Now lists the agents that need you, each with why, such as "Asking you a question", "Asks you to do something" or "Reported an error". A row goes once you answer, once the agent goes on without you, or when you dismiss it. Click a row to open the agent at its prompt or the action it asked of you.
- Now also has a row for each agent process that runs away with memory or CPU, saying what the agent's card says, such as "Release notes left vite running". Each counts on the badge until the process ends or someone clears it, on any device. See [Devices and links](devices.md).
- Now has a row for each disk that's nearly full too, such as "Nearly out of disk space, with 3.2 GB free". It stays until there's room again. Click it to open what can go on that device. See [When a disk runs short of space](devices.md#when-a-disk-runs-short-of-space).
- Earlier lists past notifications from every connected device, newest first. Unread ones have a dot. Show more loads the next 20. An agent you deleted reads "This agent is gone".
- Mark all as read marks every notification read, and Clear forgets the ones under Earlier. Both take the rows out of Now, and Undo puts them back for five seconds. When something new comes in during those seconds, Clear leaves everything under Earlier, so you don't miss it, and says so.
- Notification settings opens Settings › Notifications.

Opening an agent anywhere marks its notifications read. Turn off Show the badge and the bell shows no count, but a click still opens it. ⌘J still opens the next agent waiting on you.

## Dismiss what you don't want to hear about

<!-- id: notifications/dismiss -->

Dismiss a prompt, an action or a run that waits for your review, and MaxHQ stops telling you about that one, on every device: it leaves the bell, **Needs you**, the badge and your notifications, and its reminders stop. It answers nothing, so the agent or the run still waits.

- In the bell or in **Needs you**, point at the row and click the ×, or press Delete with the row in focus.
- On a run's card in the sidebar, point at its row and click the ×.
- Right-click the agent and pick **Dismiss notification**.
- On a notification from your computer, press **Dismiss**. On a Mac, point at the notification to see it. Closing a notification only takes it off the screen.
- On the phone, tap the × on the card, or swipe the agent's row and tap Dismiss.

Undo puts it back for five seconds. After that you still find it:

- The agent keeps its card in its own pane and says **Input** in gray in the sidebar. Right-click it and pick **Put notification back** to count it again.
- A run folds under "1 dismissed run still waits", below the other runs' cards. Open the line and click the bell on the run to put it back.
- Earlier in the bell says "Still waiting on you in the agent".

What the agent asks next notifies you as usual, and so does a run that asks again at a later step. An action you put off with **Later** comes back at its time whatever you dismissed meanwhile. A device whose `maxd` is older than MaxHQ 1.2 can't put a dismissed prompt back or dismiss a run, so those choices don't show there.

This differs from **Dismiss** on a question's own card, which stops the agent's turn. See [Permissions](permissions.md).

## Turn on notifications

<!-- id: notifications/turn-on -->
<!-- covers: settings/notifications -->

Turn on Show notifications in Settings › Notifications to get alerts from your agents. They show in Notification Center on a Mac, the notification center on Windows, and as desktop notifications on Linux. The system has to allow them too.

1. Open Settings and pick Notifications.
2. Turn on Show notifications.
3. Click Send a test notification. The first time, macOS asks whether MaxHQ may notify you.
4. If the page says notifications are turned off for MaxHQ, click Open System Settings and allow MaxHQ there. On Windows the button reads Open Windows Settings.

The test shows one notification whichever alert kinds are on. The top line says what the system allows, such as "macOS shows MaxHQ's notifications." Windows says Windows, and Linux says your system. Linux has no settings button, and shows notifications only with a notification server running. Without one the line reads "This build can't show notifications."

## Pick which alerts you get

<!-- id: notifications/alerts -->
<!-- covers: settings/notifications -->

The Alerts section of Settings › Notifications picks the kinds you get. They are the same kinds your phones get.

- Needs input: an agent asks for a permission, an answer or a secret, or asks you to do something. MaxHQ's own cards count too, such as one asking whether an agent may message, start or move another agent: the alert says what's asked, such as "Planner wants to message Release notes", and the agent shows under Needs you until you answer, the card times out or you stop its turn. It alerts at once, unless that agent's pane has focus.
- Approvals: a run waits for your review on GitHub, such as a release at its signing step. It alerts once for each environment the run waits on, and goes when the run is reviewed. See [Runs that wait for your review](approvals.md). New commits on a pull request you had merge by itself come here too. See [Review a project's pull requests](projects.md).
- Error: an agent stopped on an error.
- Finished: a turn ended while you were away, with nothing left for the agent to wait for. It says what the turn ended with, from the first sentence or heading of the agent's reply. Something the agent left running shows by the words it gave the command, such as "Still running: Dev server (localhost:5173)", or as a server by its port, never by its command line. An agent waiting on its own work, such as a command it marked with `wait_on`, shows Waiting and doesn't alert.
- Updates: an agent asks you to look while it keeps working.
- Limit: an agent waits for a usage limit to reset. The notice before a banked Codex reset expires comes under Limit too. Your phones also get a Limit push when an agent's process uses too much memory or CPU. A disk that runs short of space alerts under Limit on both, once when it's getting low and once when it's nearly full.

Finished and Limit alert only when no pane shows that agent. Each alert shows once and goes away when the agent's state clears or you dismiss it on any device. A push stays on a phone until you open MaxHQ there. An alert that says just what the same agent's last alert said stays quiet for 10 minutes, so an agent that ends turn after turn the same way alerts once. Change that for each device under Repeated alerts, in the Alerts card of its settings. A prompt always alerts. Click one to open the agent's pane, at the card it waits on when it waits on you.

When an agent CLI updates on a device and brings new models, or can't install, the bell lists it under Earlier, such as "Updated to 2.1.358, with Opus 5.6 and Sonnet 5.6". Click it to open that device's CLIs. Updates without new models aren't listed. See [Updates](updates.md).

When a device restarts, its agents come back without alerting again for what they showed before it went down. The ones that were busy, working or waiting on you, get one Error alert between them, such as "Restarted while 3 agents were busy. 1 waits for you." Click it to open the list of them, those that wait for you first, and click one to open it. The bell keeps the same notice under Earlier, and your phones get the same single push, whose tap opens the list. If you quit MaxHQ and open it again soon after, the alert doesn't show a second time.

## Pick which agents notify you

<!-- id: notifications/quiet-agents -->
<!-- covers: settings/device/alerts -->

Each agent notifies you about everything, only when it needs you, or nothing. The choice holds for the alerts on your computer, the pushes to your phones, the bell and the badge alike.

- For one agent, right-click it in the sidebar and pick Notifications. On a phone, press and hold it.
- For a project, pick Notifications in the project's menu. It goes for the project's agents on every device that has it.
- For a device, use Agents notify you about, under Which agents notify you in its Alerts card, in Settings › Devices and phones.

Default leaves it to the next one: an agent follows its project, and a project follows the device. Only when it needs you keeps permissions, questions, actions and errors, and leaves out finished turns, updates and limits. With Nothing no alert comes at all, but an agent that waits on you still shows under Needs you and still counts on the badge.

An agent can start another one as quiet, for a test or a helper. Its notifications then go to the agent that started it, as messages, and the sidebar marks it with a small bell that's crossed out, such as "Quiet, started by Release checklist". When it asks for something only you can give, the agent that started it hears that, and tells you. If that one can't, because it was deleted, stopped, waits at its usage limit or runs on a device that's off, the prompt comes to you as any other. You can turn a quiet agent on in its menu at any time, and no agent can change what you picked. Turn off Agents may start quiet agents and you hear those agents too.

Sessions outside your projects covers what nobody started in MaxHQ, such as `claude -p` or `codex exec` run by a script in a temporary folder. They notify you only when they need you, at first, and not at all from a place you ignored. A script that wants none of its sessions to notify you runs them with `MAXHQ_NOTIFY=none` in their environment.

What a device says by itself always comes: a banked reset that expires, a run that waits for your review, a restart, an update, and a process that runs away with memory or CPU. An agent's runaway processes reach your phone once an hour at most, and only while one still runs.

## Choose alert sounds

<!-- id: notifications/sounds -->
<!-- covers: settings/notifications -->

Under Sounds in Settings › Notifications, Prompts plays a sound for alerts that wait on you, and Other alerts plays one for the rest.

- Prompts covers Needs input, Approvals and Error. It's on by default.
- Other alerts covers Finished, Updates and Limit. It's off by default.

Sounds follow the alert kinds you picked, so a kind that's off makes no sound either.

## Show a count on the bell and the app's icon

<!-- id: notifications/dock-badge -->
<!-- covers: settings/notifications shortcut/open-the-next-agent-waiting-on-you -->

Show the badge, under Badge in Settings › Notifications, puts how many agents need you on the bell and on MaxHQ's icon: in the Dock on a Mac, the taskbar on Windows, and your dock or panel on Linux. It's on at first. Turn it off and neither shows a count, though the bell still opens its lists. Each agent counts once.

Pick what counts, for the bell and the icon alike:

- Waiting on you: a permission, a question or a consent card.
- Finished: a turn ended and you haven't opened it.
- Updates: an agent asks you to look while it keeps working. It counts until you open the agent.
- Failed or stopped with an error.

macOS hides the Dock badge when notifications or badges for MaxHQ are off in System Settings, and the bell still counts. Windows and Linux show the count whatever the notification settings say. To work through the agents the badge counts, press ⌘J to open the next agent waiting on you.

## Pick how prompts look and wait

<!-- id: notifications/prompts -->
<!-- covers: settings/colors settings/needs-you settings/action-timing -->

Three cards in Settings are about what waits on you: Colors, under Notifications, and Needs you and Action timing, under Actions and approvals. Each has its own **Reset to default**.

**Colors** pick the color of **Questions**, the cards and rows that wait for your answer, green at first, and of **Actions**, the ones that ask you to do something, orange at first. Pick a swatch from the app's palette, or the last circle for **Custom…**, a color of your own. The **Preview** draws both cards in the light and the dark theme as you pick. The colors are this computer's, like the theme.

**Needs you** sets how this computer shows actions:

- **Pulse a new action for**: how long a required action's row pulses before it stays still and shows its age. 30 minutes at first, or never.
- **Later offers**: the times Later puts an action off by, 15 minutes, 1 hour and 3 hours at first. Remove one with its ×, or add one with Add, from the list or **Custom…**.
- **Tomorrow morning at**: the hour of Later's last choice, 09:00 at first.

**Action timing** is each device's, since its maxd keeps the clocks and acts on them even while the app is closed. Pick the device at the top when you have more than one. Each timing offers its presets and **Custom…** for a number of your own.

- **Remind me**: when a required action reminds you again, after 30 minutes and after 4 hours at first. Add or remove times, or turn the switch off for none.
- **Optional actions wait**: how long an optional action waits before the agent takes its fallback, when the agent doesn't say. 30 minutes.
- **Remind me before the fallback**: one reminder this long before, 5 minutes, or none.
- **Close required actions after**: when a required action nobody did closes quietly, 3 days, or never.
- **Wait for a quick answer**: how long an agent's call waits when it asks for a value, so the value lands in the same turn. 1 minute, at most 5.
- **Keep a secret's file**: how long a password or key you typed stays in its file, 24 hours. It goes sooner when the agent stops.
- **Check every**: how often MaxHQ looks while it watches for the result itself, 5 seconds.
- **Open actions per agent**: how many one agent may have open, 3. An agent asking for more is told to combine them.
- **Remember answers for**: how long an agent asking again for the same thing gets the earlier answer, 12 hours.

A device whose maxd is older than actions keeps none of these, and the card says to update it.

## Get alerts on your phone

<!-- id: notifications/phone -->

Every paired device pushes the same alert kinds to your phones, so you hear about an agent with your computer closed. The pushes need a key set up once, in Settings › Phones: Phone pushes for an iPhone, Android pushes for an Android phone.

1. Pair the phone in Settings › Phones.
2. Send the key from Phone pushes, an Apple APNs key, or from Android pushes, a Firebase service account key. Each device then holds it and sends pushes itself. An Android phone also needs an app built with your own Firebase project. See [Phones](phones.md).
3. On the phone, open Settings, then Notifications under App, and tap Turn on. iOS asks once, and so does Android 13 or later.
4. Pick the kinds the phone gets on the same page.

No push arrives for the agent the phone has on screen.
