<!--
SPDX-License-Identifier: MIT
Copyright (c) 2026 Max Boksem
-->

# Agents and the composer

How to start an agent, talk to it, answer what it asks, and keep track of many at once.

## Start an agent

<!-- id: agents-composer/start -->
<!-- covers: view/tour-start-agent view/agent shortcut/new-agent shortcut/start-the-agent-in-the-new-agent-form settings/device/new-agents -->

Press ⌘N, or click **New agent** at the foot of the sidebar or in a project's menu. MaxHQ starts the agent and holds it, and its pane opens once it's up.

1. Pick the **Project**, or **Use a local folder** to pick a **Folder** on any connected device.
2. Pick where it runs: **Runs on** for a project's workspace, or **Device** for a folder. A container workspace also takes a branch. For a folder in a git checkout, turn on **In its own worktree** to keep the agent's work apart from that checkout, see [Projects and workspaces](projects.md).
3. Pick the **Agent**, which is the account it uses, then its **Model**, **Effort** and **Mode**. **Local** runs it on a model on your own hardware, see [Local models](local-models.md).
4. Give it a **Title** and a **First message** if you like. Without a title, the CLI or the first message names it.
5. Click **Start agent**, or press ⌘Enter in any field.

What you leave alone starts as you picked it the last time in that project, or on that device for a project you haven't started one in. A mode comes back only in the workspace you picked it for. Closing the form keeps what you typed for the next time you open it, until you click **Clear** or quit MaxHQ. You can also close it while the agent starts, and the agent then shows in the sidebar once it's up. If it doesn't start, the sidebar says why, and the form has what you typed again.

When you leave the place open, MaxHQ picks the device with the most free CPU and memory. A device's **New agents you don't place** setting, under **Placement** in its **New agents** card, can make it preferred.

## Pick a mode

<!-- id: agents-composer/modes -->
<!-- covers: settings/device/new-agents -->

The mode says what an agent may do without asking you. Pick it in the New agent form, or later from **Permission mode** in the composer's footer.

- **Ask first** asks before every edit and command.
- **Accept edits** applies edits, and commands still ask.
- **Auto** approves what looks safe and runs the repository's own test, build and lint scripts without asking. Use it on repositories you trust. MaxHQ asks "Use Auto mode?" the first time.
- **Plan only** reads and plans, and changes nothing. Codex doesn't have it.
- **Full access** never asks. Use it in a workspace container.

Each device sets the **Default mode** for new agents in its **New agents** card. It's Auto on a Mac and Full access on Windows and Linux until you change it. Running agents keep theirs.

## Change an agent's model

<!-- id: agents-composer/model -->
<!-- covers: view/tour-model -->

The model an agent runs is under its message box. Click it for the list, and pick another. The agent's next message runs on it, and a turn that's under way ends on the one it has.

A model of another account moves the agent there.

## Set how hard an agent thinks

<!-- id: agents-composer/effort -->
<!-- covers: settings/device/new-agents -->

For Claude Code and Codex agents whose model has effort levels, the composer's footer shows the current level, such as **High**. Click it for **Effort** and drag the slider to pick a level; **Default** marks the model's own.

The levels come from the CLI, for each model, so not every model has every one. From lowest to highest they read **None**, **Minimal**, **Low**, **Medium**, **High**, **Extra high** and **Max**. A level MaxHQ doesn't know yet shows under the CLI's own name.

A change applies from the next message you send. Only agents MaxHQ holds have it, not sub-agents or sessions started in a terminal.

New agents start at the level their device sets. To change that, open Settings, then **Devices**, pick the device, and on its **Agents** tab use **Claude Code effort** or **Codex effort** in the **New agents** card. **Effort** in the New agent form picks another for one agent. **Settings** on the device's page opens the device's settings.

## Pick when an agent compacts

<!-- id: agents-composer/compact-at -->
<!-- covers: settings/device/new-agents -->

Claude Code and Codex agents compact their conversation once its context reaches a point: the CLI sums up what came before and carries on from that. Every message sends the whole context again, so compacting sooner sends less with each one. Until you pick a point, an agent compacts where its model does, as the window fills, which is the most context it can keep.

Right-click the agent, or open **Memory and CPU** in the **More** menu of its header, and pick **Compact at**: **Device default**, which says where that is, 100k, 150k, 200k, 300k, 500k, **Model's own** to leave it to the model, or **Custom…** to type a point of your own, in thousands of tokens from 100k to 10M. A Claude Code agent takes the change at once, a Codex agent when its conversation next loads. When the point comes before the end of the window, the context meter in the header marks it with a tick, and pointing at the meter says "Compacts at 200k".

Only Claude Code and Codex agents MaxHQ holds have it, not Cursor agents, sub-agents or sessions started in a terminal. Each device sets the default per vendor with **Claude Code compacts at** and **Codex compacts at** in its **New agents** card.

## Compact before you go on with a large conversation

<!-- id: agents-composer/compact-offer -->

A CLI's vendor keeps a conversation cached for a while after each turn, which makes the next message cheap. Once that's over, the next message reads the whole conversation again at full price.

When you come back to such an agent and its conversation is 200k tokens or more, a line in the composer says so as you click into it or type, such as "This conversation is 310k tokens and no longer cached. Compact first?"

- **Compact** has the agent sum up the conversation, as `/compact` does. What you typed stays in the composer for after it.
- **Not now** hides the line until the conversation goes cold again after another turn. So does sending your message.

Compacting reads the whole conversation once too, so it saves nothing on the first message. It saves on every step after that, which is why MaxHQ offers it only for large conversations. The summary drops detail, so skip it when the agent still needs the exact words.

MaxHQ never compacts by itself here. The line shows for Claude Code and Codex agents, on a cloud service such as OpenRouter too, but not on a local model. Claude Code says when its cache ends. The others don't, so MaxHQ waits an hour, which is as long as a cache usually lasts. The phone's composer shows the same line.

## Send a message

<!-- id: agents-composer/send -->
<!-- covers: shortcut/send-or-queue-while-the-agent-works shortcut/send-at-once-to-steer-the-agent shortcut/new-line shortcut/bring-back-an-earlier-message-with-the-caret-at-the-start settings/composer -->

Type in the composer at the bottom of an agent's pane and press Enter. Shift-Enter or Option-Enter starts a new line. Off a Mac, Option is Alt.

While the agent works, Enter does what **While an agent works, Enter** says in the **Composer** card, under **Chat** in Settings:

- **Queue** waits until the agent finishes, then sends.
- **Steer** sends at once, and the agent reads it between steps.

⌘Enter does the other one.

With the caret at the start, the Up and Down arrows bring back earlier messages.

You can write to a sub-agent while it works. Open its pane and send:

- On Claude Code the sub-agent gets the message itself, at its next step. Until then it waits above the composer, where you can edit it or take it back. There's one Send button, since there's nothing to queue behind. When the sub-agent is done, the agent that started it reads what you wrote too, so the change of course doesn't look like a mistake. A file or picture goes along by its path, which the sub-agent opens itself, and a message can have 9,000 characters.
- Where the sub-agent can't get it, the message goes to its lead, the agent at the top that runs it, and says which sub-agent it's for. The composer says so and names the lead, so click its name to follow it there. That's so for Cursor and other agents, and for a Claude Code that's too old or whose settings forbid hooks. On Codex the model decides: it says for each sub-agent whether you may write to it, and most current models keep theirs to the lead.

A message the sub-agent never read, because it finished first, goes to the lead the same way. So does a slash command, since it acts on the whole session. Stop in a sub-agent's pane stops only that one, on Claude Code and Codex. Its mode and model are its lead's to change. The phone does the same.

Under **Typing** on the same page, **Check spelling** underlines misspelled words in the composer and in notes, and **Correct spelling automatically** lets macOS fix words as you type. It's only on macOS, and grayed out on Windows and Linux.

With **Suggest replies** on, the composer shows a likely answer, dimmed, when an agent asks something. Tab takes all of it, the right arrow takes a word, and Escape hides it until the agent's next reply. Nothing is sent until you press Enter. It shows nothing when only you can know the answer. The first time it could help, a line in the composer offers to turn it on. It needs a Mac with macOS 26 and Apple Intelligence on.

## Talk instead of typing

<!-- id: agents-composer/speech -->
<!-- covers: settings/speech -->

On a Mac with Apple silicon, every box you write in has a microphone: the composer, the dispatcher, a new agent's prompt, answers, notes, line comments, commit messages, pull request comments and tasks. Click it to start and again to stop, or hold it while you talk. `⇧⌘L` does the same. Escape cancels and leaves the box as it was.

- The first press asks which speech model to use. MaxHQ looks for one you already have, such as in the Hugging Face cache, and offers a download. You can also pick a file of your own, in the GGUF format.
- While you talk, your words show dimmed and dotted, since they can still change. When you stop, they go in at the caret as normal text, and one undo takes them out.
- Nothing is sent by itself. Send, pressed while you talk, waits for your words and then sends.
- It all runs on your Mac. No audio is saved or sent anywhere.
- The microphone is on only while you can see that it is. When the screen locks, the Mac sleeps, or the window or the button goes out of sight, MaxHQ stops listening. So does 15 seconds of silence, which you can change, and ten minutes of talking. What you said by then waits in the box and isn't sent.

macOS asks once whether MaxHQ may use the microphone. If you said no, turn it on in System Settings, under Privacy & Security, Microphone.

**Speech to text**, under **Chat** in Settings, has the rest:

- **Microphone button** turns it all on or off.
- **Speech model** shows the one in use, with **Change…**, and **Remove** for one MaxHQ downloaded.
- **Microphone** picks which one to use, and **Key to dictate** changes the key.
- **Language you speak** is there for a model that knows several.
- **Words to get right** takes names it can't know. It already listens for your files, your branch and words developers say.
- **Stop when nobody speaks** sets how long a silence ends it.
- **Send when I stop** sends in the composer and the dispatcher once you stop it yourself. It's off to begin with.
- **Free the memory** sets how long the model stays loaded after use. It takes about 1 GB.

An Intel Mac has no speech to text: writing a sentence down would take longer there than saying it. Windows and Linux don't have it yet.

## Change or send a queued message

<!-- id: agents-composer/queue -->
<!-- covers: shortcut/edit-the-last-queued-message-from-an-empty-composer -->

A queued message waits above the composer with "Queued, sends when this turn ends", and goes when the agent's turn ends.

- **Steer now** sends it at once while the agent works.
- **Edit** puts it back in the composer. From an empty composer, the Up arrow edits the last one.
- **Remove** drops it.

When the agent waits on an approval or a question, the composer reads "Queue a message for after this turn". **Send now** (⌘Enter) skips what's waiting and sends your message now. **Go to the request** scrolls to the card.

## Switch model while the agent works

<!-- id: agents-composer/queued-switch -->

Pick another model or effort level while a turn runs, and the switch waits for the turn to end. A pill above the composer says so, such as "Opus 5.6 after this turn".

A model of another account, which moves the agent there, waits the same way.

1. Pick the model in the composer's footer or the agent's header. Pick again to replace it.
2. Queue what the agent does next as usual. It says "Queued, sends after the switch", and goes once the agent runs the new model. With nothing queued, the agent waits on the new model.

Click the pill, or open the model picker again, for more:

- **Switch now** doesn't wait. Claude Code takes a new model from the turn's next step. For anything else the turn stops, and the line under the button says so.
- **Switch now, then continue** stops the turn, switches, and asks the agent to go on with it.
- **Don't switch**, or the pill's ×, takes the switch back. Queued messages then go to the agent as it is.

An agent's CLI keeps running the version it started with, which may be too old to know a new model. The CLI then restarts first, on the same conversation. That waits for anything the agent left running, such as a dev server, and on Codex for the account's other agents to finish their turns, since they share a CLI. **Switch now** ends what the agent left running, but never another agent's turn.

When a switch fails, the conversation says why and the pill reads "Couldn't switch to Opus 5.6". Queued messages wait until you pick **Try again**, another model or **Don't switch**, so none runs on the wrong model.

To restart the CLI alone once the turn ends, right-click the agent, or open **Memory and CPU** in the **More** menu of its header, and pick **Restart CLI after this turn**.

## Add context with pills

<!-- id: agents-composer/pills -->

Type a trigger in the composer to pick something, and it goes in as a pill the agent can read.

- `@` picks files, folders, agents and notes.
- `#` picks pull requests and issues. Pasting a GitHub link to one with formatting, `⌃⇧V`, turns it into a pill too, such as a pull request on owner/repo. `⌘V` leaves it as text. In a GitLab project `#` picks merge requests and issues, a link to one on a GitLab a device is signed in to becomes a pill the same way, and so does a project's path with a number typed after it, such as group/sub/app#12.
- `$` picks skills.
- `/` as the first word lists the agent's commands. See the next section.

To quote part of a conversation, select the text and choose **Add to chat**.

A message that starts with `!` runs as a shell command instead, and `!!` keeps it from the agent. See [Terminals](terminals.md).

## Use an agent's / commands

<!-- id: agents-composer/slash-commands -->

Type `/` as the first word of a message to list the commands the agent's CLI offers, such as `/compact` or `/review`. Each row shows the command, what it takes in dim text, such as `[instructions]`, and what it does. A tag says where it comes from: Project, User, Plugin, Skill or MCP. The CLI's own commands have no tag.

1. Type `/` at the start of the message, then part of a command's name or of what it does.
2. Pick a command. It goes in the box as `/name`, with what it takes shown dimmed until you type.
3. Type what it takes, if anything, and send.

- Some commands open MaxHQ's own control instead, so MaxHQ and the CLI keep the same setting. `/model` opens the model picker and `/effort` the **Effort** slider, and on Codex `/permissions` opens **Permission mode**.
- `/clear` on Claude Code and `/new` on Codex open **New agent** in the same project. The CLI's own would start a session the agent doesn't follow.
- Codex gives MaxHQ no list, so its menu has the commands MaxHQ can run for it: `/model`, `/permissions`, `/review`, `/compact` and `/new`. `/review` alone reviews your uncommitted changes, and with words after it reviews what they ask for.
- Commands that only work in the CLI's own terminal are left out, and so is one whose control the agent doesn't have, such as `/effort` for a model with no effort levels.
- Until the agent's CLI has started, the menu borrows the list another agent of the same CLI had in the project, marked **From an earlier session**. With none, it says "Commands show once the agent has started".

The phone's composer lists the same commands.

## Give an agent control with a pill

<!-- id: agents-composer/control-pills -->

An agent pill in the composer ends in its level, Read or Control. The words just before it suggest one: after "summarize" the pill stays Read, and after "tell" or "take over" it turns to Control. Click the level to change it.

- Read lets the agent you write to read that agent.
- Control also lets it message, stop and move that agent. The level is dashed until it holds that control, and filled once it does.
- A pill of an agent whose device runs an older maxd reads only, and its level says so.

When you send a message with a Control pill the agent doesn't hold yet, a box above the composer asks first: Give Planner control of Release notes? It says what control lends and what a message can make the other agent do in its mode, and warns when the two would control each other.

1. Under Lasts, pick Until you take it back, or Until Planner finishes this reply.
2. Click Allow and send to give control and send the message. With several agents, untick any that should go as Read.
3. Or click Send with Read only to send it without giving control, or Keep editing to go back to your words.

Return doesn't answer the box, so a quick send can't give control by mistake. If a device refuses the control, the message stays in the composer and the reason shows below it.

While control holds, the holder's header shows a chip such as Controls Release notes, and the other agent's shows Controlled by Planner. Click a chip for since when and until when, Take back control, and Open the other agent. The chip on the controlled agent also opens Who can reach this agent. See [Permissions](permissions.md).

## Attach files and pictures

<!-- id: agents-composer/attach -->
<!-- covers: shortcut/attach-files -->

Give an agent files, folders or pictures along with your message.

- Click the paper clip, **Attach files or folders**, or press ⌘U.
- Drop files on the composer.
- Paste a picture.

The attachments show above the text, and go with the next message you send. A queued message keeps its attachments.

A video you or an agent sends, such as an MP4, MOV or WebM file, shows in the conversation as a video. Click **Load video** to play it there. The agent itself gets a video as a file, at a path it can open with its tools.

To attach from the phone, see [Phones](phones.md).

On a Mac, photos you copy on an iPhone paste into the composer through Universal Clipboard, several at once.

## Fit pictures for agents

<!-- id: agents-composer/pictures -->
<!-- covers: settings/device/pictures settings/composer -->

Each vendor limits how big a picture its agents read. Before an agent gets a picture, its device converts one the agent can't read and shrinks one past those limits. This covers pictures you attach, paste or pick with @, wherever the agent runs, a container included. Files in a project folder are never changed.

To change it, open Settings, then **Devices**, pick the device, and on its **Files** tab open **Advanced** to find **Pictures**. Each device keeps its own choices.

- **Fit pictures for agents** is on by default. Off sends each picture as it came, and an agent may refuse a big one.
- **Each vendor's limits** has a long edge and a size cap for Claude Code, Codex, Cursor, Cloud services (Claude Code on a service such as OpenRouter), Local models (Claude Code on a model server you run) and Other agents. **Default** uses the number the vendor documents, or 2,000 px and 3.75 MB where it names none.

| Vendor          | Long edge | Size cap |
| --------------- | --------- | -------- |
| Claude Code     | 2,576 px  | 3.75 MB  |
| Codex           | 2,048 px  | 3.75 MB  |
| Everything else | 2,000 px  | 3.75 MB  |

iPhone photos are often HEIC, which only a Mac reads. On a Mac, **Convert HEIC photos to JPEG** under **Composer** in Settings turns one you attach for an agent on Linux or Windows into a JPEG before it uploads. It's on by default. The iPhone app always sends a HEIC photo as a JPEG.

## Zoom into a picture

<!-- id: agents-composer/zoom -->

Click a picture in a conversation to see it whole over the window. It zooms and pans as in Preview, and so does a picture open in a file pane.

- Pinch, or scroll with ⌘ held, to zoom around the pointer.
- Scroll or drag to move around a picture bigger than its frame.
- Double click to go between fitted and actual size.
- Press + or - to zoom, 0 to fit it and 1 for actual size.
- The control in the corner has **Zoom out**, **Actual size**, **Zoom in** and **Zoom to fit**, then **Save image…** to save it as a file and **Copy image** to put it on the clipboard.

A picture zooms from 10% to 800%.

## Answer an approval card

<!-- id: agents-composer/approval -->
<!-- covers: view/tour-answer shortcut/send-the-picked-answer-on-a-card-that-waits-on-you -->

When an agent wants to run a command or make an edit its mode doesn't allow, it shows a **Permission request** (Claude Code) or **Approval request** (Codex) card, and waits.

1. Read what it wants to do.
2. Click one of the options the CLI offers. With the card in focus, 1 to 9 pick one and Enter sends the one marked ⏎, which is the main one until you pick another.

A key you didn't mean for a card never answers it. One you go to with ⌘J, a click or Tab takes your keys at once. One that shows up or gets the focus by itself leaves them alone for half a second, and never takes the focus while you type. A key you hold counts once, and text you type on a card goes to the composer. After you answer, the next card that waits has your keys, or else the composer.

To turn it down and say why, type in **Reason for denying** (or **Reason for declining**), next to the button that refuses, then press Enter or click that button. Enter in an empty field does nothing. Claude Code reads the reason and the turn continues. Codex gets it as your next message.

The card then reads **Request allowed** or **Request turned down**. For a session started in a terminal, answer in the terminal; MaxHQ can't answer a session it doesn't hold.

## Answer a question

<!-- id: agents-composer/question -->
<!-- covers: shortcut/pick-that-answer-on-a-card-that-waits-on-you -->

When an agent asks you something, it shows **A question for you** (or several questions) and waits.

1. Pick an option. With the card in focus, the keys 1 to 9 pick that option.
2. Or pick **Something else** and type your own answer.
3. Click **Send answer** (or **Send answers**).

To skip the questions, click **Dismiss**. That stops the turn too.

When Claude Code proposes a plan, it shows as a **Proposed plan** card.

## Answer the agents an agent started

<!-- id: agents-composer/started-asks -->

When an agent starts others, their approvals, questions and actions also show in its own pane, above the composer, so you can answer without switching. That goes for the agents those started too, and for sub-agents.

One card shows at a time, the one that waits longest first, with the agent's name and its place, such as "1 of 3".

1. Answer it as you would in that agent's own pane. The next one takes its place.
2. Use the arrows beside "1 of 3" to go to another one, or click the agent's name to open it.
3. Click **Hide until another agent asks** to fold them into one line. Click the line to open them again.

- When the agent whose pane you're in waits on you too, its own card comes first. The others stay one line, "Answer this agent first", until you've answered it.
- Return and the number keys answer one of these cards only after you click into it or Tab to it. The keyboard never moves there by itself.
- A new card takes no clicks for half a second, so a click meant for the one before it doesn't answer it.

A pane too small for the card shows one line instead, with the name of the agent that waits. Click the name to open that agent.

The phone shows them the same way, above the composer.

## Stop a turn or an agent

<!-- id: agents-composer/stop -->
<!-- covers: shortcut/stop-the-agent-s-turn -->

To stop what an agent is doing right now, click the stop button in the composer, **Stop this turn**, or press ⌘.. The agent keeps its conversation and waits for your next message.

To end the agent's process, open the **More** menu in its header and pick **Stop agent**. Its pane then reads **Stopped**: "The conversation stays. Resume starts it again, and so does sending it a message." Click **Resume**, or just send a message. Its terminals keep running, and the sidebar marks it **Paused** until it starts again. Hover its status dot and it says the same: "You stopped it. Resume starts it again, and so does sending it a message."

The same menu can copy the session ID, **Export as Markdown…** or **Copy as Markdown**, and **Delete agent**.

## Work through what needs you

<!-- id: agents-composer/inbox -->
<!-- covers: shortcut/open-the-next-agent-waiting-on-you shortcut/settle-and-go-to-the-next-agent-waiting-or-settle-the-picked-ones shortcut/pin-or-unpin-the-chosen-agents shortcut/undo-the-last-change-while-its-notice-shows settings/device/settling -->

The sidebar works as an inbox: agents that need you rise to **Needs you**, and the bell in the title bar counts them among your notifications.

1. Press ⌘J to open the next agent waiting on you.
2. When you're done with it, press ⇧⌘S to settle it and go to the next one.

A settled agent moves to the **Settled** shelf and MaxHQ stops its process. New activity brings it back. Press ⇧⌘P to pin an agent to the top. ⌘Z undoes the last change while its notice shows.

**Needs you** holds only agents waiting on an answer, such as an approval card or a question. An agent that finished a turn you haven't read stays under its project, marked **Done, unread**, and ⌘J skips it. The bell and the app's badge still count it while **Finished** is picked under **Badge** in Settings, under **Notifications**, as it is at first. Opening the agent clears it. To take an agent out of **Needs you** without answering it, point at its row there and click the ×. It still waits, and says **Input** in gray under its project. See [Dismiss what you don't want to hear about](notifications.md#dismiss-what-you-dont-want-to-hear-about).

Right-click an agent, or click its **⋯**, for **Settle**, **Snooze**, **Pin**, **Rename** and more. Select several to act on them at once.

Agents with no activity settle on their own after **Auto-settle after** days, set per device in its **Inbox** card. The switch **Auto-settle when idle** turns that off for one agent.

## Read what an agent is doing

<!-- id: agents-composer/status -->
<!-- covers: settings/device/settling tool/wait_on tool/post_update -->

The dot by each agent and the line under its name say what it's doing, in the sidebar, the inbox, its header and on your phone.

- **Working**: it's in a turn. When it posts an update while it works, the line adds it, as in **Working · Update: iOS passes**, and the update shows in the conversation as a card.
- **Waiting**: its turn ended, but it waits on work of its own and goes on by itself when that ends. The line says what: **Waiting on 2 agents**, **Waiting on pnpm test**, or **Waiting · wakes at 14:20** for a wakeup it set. Its dot spins, unless your system asks for reduced motion. A waiting agent never counts on the badge, and Stop still stops it.
- **Done · serving**: its turn ended and it left something running, such as a dev server. The line names the lowest port it serves, as in **Done · serving :5173**, or else what runs.

A command shows what it prints while it runs: the last lines sit under its step and follow the end, for a command in the background too. Scroll up in them and they hold still until you're back at the end. **Show all** above them opens all of the output. Click the step to leave only its line for as long as the command runs, and again to open all of the output. Once the command ends, the step is one line again, unless you opened it. The phone shows fewer lines. With Claude Code, the output starts about two seconds in, and an older version of it shows the output only at the end.

Claude Code and Codex agents get two tools of their own for this, which need no permission. **Post an update** posts the update. **Wait on a background command** marks a command or monitor the agent started in the background, so it stays **Waiting** until that ends; only Claude Code has background commands to mark. Every agent can use it to wait on a command you ran with ! and sent it, as [Terminals and ! commands](terminals.md) says.

An agent with an update counts on the bell and the badge until you open it, while **Updates** is picked under **Badge** in Settings. A command the agent runs in the background without marking it counts as left running. To have such commands keep it **Waiting**, set **Background commands it didn't mark** to **Waiting** under **Agent status** in the device's **Inbox** card.

## Do what an agent asks of you

<!-- id: agents-composer/actions -->
<!-- covers: tool/request_action -->

Sometimes an agent needs you to do something outside the chat: plug a phone into a computer, type an IP address or a password, or sign in somewhere. It asks with **Ask the user to do something**, a tool every agent has that needs no permission. The ask shows as an **Action for you** card in its conversation, in **Needs you** after the questions, in the bell, and as a notification on your computer and phones. The card says what to do, why, which machine to do it on, and the steps.

- **Done** tells the agent. **Add a note** opens a box for anything it should know, and Enter sends both. When the card asks for a value, type it first: an address, a URL, a path, a number or plain text is checked as you type, and the button reads **Send**.
- **Can't do this** asks why, then tells the agent, and it finds another way.
- **Later** puts the action off by 15 minutes, 1 hour, 3 hours or until tomorrow at 9:00. It leaves the badge and ⌘J, folds under **Later** in **Needs you**, and comes back with one reminder. **Bring it back** on the card ends it early.
- **Dismiss**, or Esc once you went to the card or used it, closes a required action without an answer. The agent hears with your next message.

With the card focused, Enter is Done. In a note, it sends once there's something in it. An action on another machine names it, such as "On build-box", and one a sub-agent asked says which. After a reminder the card says when it reminded you and when the next one comes.

In **Needs you**, actions come after the questions, one row per agent with its age, such as "To do · 12m", or "2 to do" when it asked for two. A new action's row pulses for its first 30 minutes, then stays still. An optional action's row shows the time left. The agent's own row gets a **To do** chip, on your computer and your phone, even while it works on, and the badge counts it until you put the action off.

While an agent waits on an action, a strip above its composer says so, with **Go to the action**. A message you send goes in at once as a new turn, and the action stays open, so the composer offers no Send now.

Once an action ends, its card folds to one line, such as "Done: Plug your iPhone into this Mac · MaxHQ saw an iPhone 16 Pro on USB". If your answer arrives after one from another device, the card says where that one came from, such as "Done on iPhone, 2 min ago". A question or an approval you answered too late says the same, such as "Answered on studio-mac, 2 min ago". In the bell, an action's row names it, such as "To do: Plug your iPhone into this Mac".

Most actions are required: the agent ends its turn and waits, which costs nothing, and MaxHQ wakes it when you act. If you type a value within a minute of the ask, it lands in the same turn. A required action reminds you after 30 minutes and after 4 hours. If nobody does it within 3 days, it closes quietly, and the agent hears with your next message.

An optional action names what the agent does without it, such as "use the emulator", and when. The card counts down with a thin bar. **Use the fallback now**, or Esc once you went to the card or used it, sends the agent ahead, and **Wait for me** makes it required. When the time runs out, MaxHQ wakes the agent to take its fallback, and **Done anyway** on the folded card still reaches it for a day after.

When MaxHQ can see the result itself, such as an iPhone or an Android phone on USB, a test host that's ready, a port that answers or a file that exists, it looks every few seconds and finishes the action for you. A password or key you type never goes into the chat: MaxHQ writes it to a file only your user can read, tells the agent where it is, and deletes it when the agent stops or after 24 hours.

An action closes when its agent withdraws it, stops or is settled, and when you stop the turn that asked it. Each of these timings is a setting of the agent's device, under **Action timing** in Settings › Actions and approvals. The cards' colors are settings of the app, under **Colors** in Settings › Notifications.

## Snooze an agent

<!-- id: agents-composer/snooze -->
<!-- covers: settings/sidebar -->

Snooze an agent to hide it until later. It returns to your inbox at the time you pick.

1. Right-click the agent and pick **Snooze**.
2. Pick an option, or **Custom…** to set a date and time or a duration, then click **Snooze**.

The options at first, each with its time on a 24-hour clock:

- **In 1 hour** and **In 3 hours**, such as "In 1 hour (14:30)".
- **This evening (18:00)**.
- **Tomorrow (09:00)**.
- **Next week (Mon 09:00)**.

An option for later today, such as **This evening**, hides once its time has passed. When the agent's account is at its usage limit, the menu also offers **Until the limit resets**.

Snoozed agents wait on the **Snoozed** shelf. **Wake** brings one back early.

To change the options, open Settings, then **Chat**, and in the **Sidebar** card edit **Snooze options** under **Shelves**. Each option is a time from now, up to 30 days, or a time of day today, tomorrow or on a weekday, which means the next one after today. The menu holds up to eight. **Add option** adds one and **Reset to defaults** brings back the list above. In the same card, **Working shelf** decides whether to **Fold busy agents into a Working shelf**; they come back to the top when they need you.

## Keep going after a usage limit

<!-- id: agents-composer/limit -->
<!-- covers: settings/device/limits -->

When an account hits its usage limit, MaxHQ can resume the agent once the limit resets. This works for Claude Code and Codex agents MaxHQ holds, not Cursor or terminal sessions.

1. Right-click the agent and turn on **Continue after the limit**.
2. When the limit hits, a card says so, with when the agent goes on.
3. To go on now with another account, pick **Move to** that account. On a Claude plan, **Use a reset…** opens Claude's Usage page. **Don't resume** cancels the wait.

Each device sets the default per vendor under **Usage limits** on its **Agents** tab in Settings. It's off by default. **Snooze at the limit** there snoozes agents that stop at a limit until it resets.

While an agent waits, the composer reads "Queue a message for when the limit resets".

## Use up one subscription before another

<!-- id: agents-composer/priority-list -->
<!-- covers: settings/device/priority-list -->

A priority list has agents use up one subscription first and go on with another after that, such as Codex first, then Claude. It's off, and nothing about it shows, until you turn it on.

1. Open Settings, then **Devices**, pick the device, and on its **Agents** tab find **Priority list**.
2. Click **Use up Codex Pro first**, or another of your plans. That turns the list on, with that plan at the top and your others below it.
3. To change it, pick each step's **Model**, **Effort** and **When**, move steps up or down, or use **Add a step**.

Turn **Use a priority list** off again and every agent stays on what it runs.

Once it's on, a project can have a list of its own, on its page in Settings, and so can an agent: open its model picker and pick **Priority list…**. Both offer **Use up Codex Pro first** too. The nearest list counts, and **No list** leaves the project or the agent out.

### What goes where

- New agents start on the first step that has room, so with Codex first they run on Codex until its limit is reached, then on Claude. Agents that other agents start are told the same. A step further down that you pick for an agent yourself stays.
- An agent you already run on Claude stays there. Moving it would hand its conversation over, which costs the work something. To move it anyway, pick **Go now** in its model picker, or give that agent the list itself.
- When a limit cuts a turn off, the agent goes on with the next step at once. With every step used up, it waits for the first one that has room again, and goes on there. Turn **Continue after the limit** off for an agent and it waits for you instead.
- What an agent left running, such as a dev server, never ends with a move: the agent waits for it, unless you pick **Go now**. An agent in Plan mode never goes to Codex, which has no plans.
- An agent that left a step goes back once it has room again, with your next message. That also needs nothing it started to be running, some time on the step it's on, and enough room on the higher one. **Stay at least**, **Room to go back** and **Moves a day** set how much.
- What costs money by use, such as OpenRouter or a sign-in with an API key, is never in a list MaxHQ suggests, and neither is a sign-in that doesn't say what it costs. You can add it with **Add a step**, and the list says when it costs money.
- Set a step's **When** to **Only what would go unused** and new agents go there only while less of its week is used than has gone by.
- **Leave some of the week unused** has agents go on with the next step before a long limit is reached. With nothing else to go to, they use the rest.

An agent never moves in the middle of a turn, and an idle one uses nothing. When nobody read an account's usage, that's never a reason to move. If a message can't go to the next step after all, it's back in the agent's queue. The dispatcher stays on the account you pick in its bar.

Another model of the same account keeps the session. Another account, also of the same vendor, starts a session of its own and gets a summary of the conversation, up to about 16,000 tokens. Sub-agents run where their lead does.

### See and steer it

The conversation says each move and why, and when the agent goes back. The model picker says which step the agent is on, what it does next, or why it stays.

- **Stay here** keeps the agent on what it runs. Picking a model yourself does that too.
- **Follow the list again** ends that.
- **Go now** moves it to the first step with room, once its turn ends.

**Tell me when an agent moves**, in the list's settings, posts each move as an update.

Each account is used by its vendor's own CLI, as you signed in to it on that device. Whether you may use more than one account of a vendor is up to its terms.

## Move an agent to another device

<!-- id: agents-composer/move -->

Move an agent when another device suits the work better, such as devbox for a long build.

1. Open the agent's **More** menu and pick **Move to…**.
2. Pick the **Device**, **Account**, **Model** and **Folder**.
3. Read what goes along and where it lands.
4. Click **Move**, or **Stop and move** while a turn runs.

A summary of the conversation carries over, and the work in the agent's folder goes along. The new agent's pane opens once it starts.

### What becomes of its work

MaxHQ looks at the folder on both devices before you can click **Move**, and says what it found.

- The commits that aren't pushed and the changes that aren't committed go along: staged and unstaged changes, new, deleted and renamed files. They go straight from one of your devices to the other over MaxHQ's own link. Nothing is pushed to GitHub or anywhere else.
- They land in a new worktree on the other device, on the agent's branch. When that branch is checked out there or has other commits there, the new one gets a number behind its name, such as `fix-login-2`. The checkout there doesn't change.
- The project's setup command doesn't run in that worktree, since it would run what came from the other device outside any sandbox. The new agent hears that, and can run it itself.
- The old folder stays exactly as it was, and you remove it when you like.
- In and out of a container it goes the same way. In a container it lands in a worktree in the work folder, where the new agent starts.
- Files git ignores stay, such as `.env` and `node_modules`. A project's settings can take env files along, see [Set up a project's new worktrees](projects.md#set-up-a-projects-new-worktrees).
- The new agent starts only once the other device has read everything back and it's the same. When something goes wrong, what landed there goes again and the agent stays where it was.

A warning names what you should know first: another agent in the same folder, whose changes go along too, a submodule, which is empty there, a link that leads out of the folder, or a changed file git was told to overlook, which stays. Git settings in the repository that run programs are listed too, since git would run them outside any sandbox. Clicking **Move** says yes to those.

Work that comes out of a container into a folder on a device gets a warning of its own. An agent in the container made those files, and outside it nothing holds back what runs them. So they're kept apart there: they land on a new branch, the project's own `.env` files on that device aren't copied in beside them, and the new agent starts without the hooks, MCP servers and settings in them until you trust that worktree.

The work stays behind, and the dialog says why, when:

- a merge or rebase isn't finished
- the folder there isn't a checkout of the same repository
- it's more than the other device takes or has disk for, see [Agents that move here](devices.md#agents-that-move-here-the-room-they-need)
- its container doesn't answer, such as one that's stopped
- maxd on one of the devices is older

You can still move the agent then. Push first if it should go on with that work.

Git compares the files as it stores them, so line endings may differ between Windows and the others. Files that Git LFS keeps come along when the old device has them.

When that device has nothing of the agent's project, the dialog shows What MaxHQ makes there first: a New container or a New checkout, with its name, where the code comes from and about how much disk it takes. Pick the other one, or a folder that's there, under **Folder**. **Make it and move** has it made, and the agent works on until it's there. Its work goes along as above, into a worktree beside a new checkout, or into one in a new container's work folder, where the new agent starts. When nothing the agent works on was pushed yet, the checkout gets the agent's own branches from its device. See [When its project isn't on that device](permissions.md#when-its-project-isnt-on-that-device).

You can also just ask the agent, on any device: "move over to devbox". It asks you on a card in its conversation, goes once its turn ends, and carries on there by itself. Stop it before then to call the move off. See [Let an agent move itself](permissions.md#let-an-agent-move-itself).

## Take over a terminal session

<!-- id: agents-composer/take-over -->

An agent you started in a terminal shows in MaxHQ, but MaxHQ only follows along. Take it over to drive it from MaxHQ instead.

1. Open the agent.
2. Click **Take over** in the banner at the top, and confirm.

MaxHQ stops the session in the terminal and carries on with it here. When the terminal session has already ended, the banner offers to continue it here.

Codex often runs a session in a background server that every terminal shares, and an editor and the ChatGPT app have servers of their own. MaxHQ can't stop one session in there, so its banner says **Open in Codex** and has no **Take over**. Close the session there, and once Codex lets go of it, which can take a few minutes, the banner offers to continue it here. To start a session you can take over, run codex --no-daemon.

Only Claude Code and Codex sessions can be taken over, and the device's maxd needs to be recent enough. On a sub-agent, **Take over** takes over its lead's session.

## Work in panes and splits

<!-- id: agents-composer/panes -->
<!-- covers: shortcut/split-right shortcut/split-down shortcut/maximize-or-restore-the-pane shortcut/close-the-tab shortcut/reopen-the-last-closed-tab shortcut/next-tab shortcut/previous-tab shortcut/show-the-tab-at-that-place-9-for-the-last shortcut/move-to-the-pane-on-that-side -->

Each agent, note, file, **Changes** view or visual you open is a tab in a pane, and you can split the main area to see several at once.

- ⌘D splits right and ⇧⌘D splits down. A pane gets at least 240 by 200 pixels: without that room the split button is off and says so, an agent you open or drop beside a pane becomes a tab in it, a tab you drag there stays where it was, and a border you drag stops at that size. Panes that are smaller already stay as they are.
- In a low pane, or while an agent there waits for your answer, what sits around the conversation folds to one line each, such as its automations and queued messages. Click the line to open it.
- ⌥⌘ with an arrow moves to the pane on that side.
- ⇧⌘] and ⇧⌘[ go to the next and previous tab. ⌘1 to ⌘9 show the tab at that place, 9 for the last.
- ⇧⌘M maximizes the pane or restores it.
- ⇧⌘W closes the tab and ⇧⌘T reopens the last one you closed.

Right-click a tab for **Float**, **Split right**, **Split down**, **Close others** and more. A floating pane has **Dock this pane** to put it back.

## Find in a conversation

<!-- id: agents-composer/find -->
<!-- covers: shortcut/find-in-the-conversation shortcut/next-or-previous-match shortcut/close-find -->

Press ⌘F in an agent's pane to search its conversation: what you and the agent wrote, the commands and what they printed, and the files, searches and pages its steps name.

1. Type what you're looking for in **Find in conversation**.
2. Press Enter for the next match, or Shift-Enter for the previous one.
3. Press Esc, or click **Close find**, when you're done.

The **Next match** and **Previous match** buttons beside the field do the same as Enter and Shift-Enter. To find an agent rather than words inside one, use **Filter** at the top of the sidebar (⌥⌘F).

## Step between your prompts

<!-- id: agents-composer/prompt-rail -->

A conversation with two or more of your prompts has a rail along its right edge, with a tick for each prompt. The tick of the prompt at the top of the view is longer and colored.

- Click a tick to go to that prompt. Point at one to read how it starts.
- The small arrows at the rail's ends, **Earlier prompt** and **Later prompt**, step to the prompt before or after. A step back past what's loaded loads the older part of the conversation.
- With the conversation in focus, not the composer, Option-Up and Option-Down step the same way. Off a Mac, Option is Alt.

Scroll up and a **Jump to latest** pill shows at the bottom. It reads "3 new items" instead when that many came in since. Click it to go back to the end, where the view follows the agent again. Its arrows step between prompts too, next to where you are, such as 4 / 12.

## Copy from a reply

<!-- id: agents-composer/copy -->

Select part of an agent's reply and copy it with ⌘C. You get its Markdown as the agent wrote it, as plain text only.

- Headings, lists, links, tables and code blocks keep their Markdown. Math comes back as `$...$`, and a Mermaid diagram as its source.
- A selection inside one code block copies just the code. A formula or a diagram copies whole, even from part of it.
- A selection that runs over several messages copies each one's Markdown, and a line for each step between them.
- To copy a whole reply, point at it and click the copy button under it, **Copy the reply as Markdown**.
- **Copy as Markdown** in the agent's **More** menu copies the whole conversation, and **Export as Markdown…** saves it in a file.
- **Copy with formatting**, `⌃⇧C`, puts plain HTML on the clipboard too, for a document, a chat or a mail. The **Keyboard** card in Settings can swap it with ⌘C, and the copy button then adds the HTML as well. See [Settings](settings.md).

## Open a file an agent names

<!-- id: agents-composer/open-file -->

Agents often write a file as code, such as `src/main.rs:12`. Once a reply is finished, a dotted line appears under each one that's there, and a click opens the file in MaxHQ's file viewer, at its line.

- It works for files in the agent's own folder and its attachments, on any device and in a container, for the kinds of file the viewer opens.
- Anything else stays plain code: a branch, a folder, a file that isn't there, or one outside the agent's folders.
- The device has to run a maxd new enough to say which files are there. With an older one, every path stays plain.
- On the phone a tap opens it the same way.

To open another file in the agent's folder, of a kind the viewer opens, press ⌘K and pick **Go to a file**, or click **Go to a file** at the top of a file you have open.

1. Type part of its name. Add a line, as in `main.rs:12`, to go there.
2. Press Enter to open it, or ⌘Enter to open it in a split.

To ask about lines of a file, select them in the viewer and click **Add to chat**. They go in the agent's message with the file's name and their numbers, and you write what you want under them. Nothing is sent until you send the message.

A command written as code, such as `pnpm test`, has a bar at its start instead, and a click offers to run or copy it. See [Terminals](terminals.md).

## Fork an agent from a reply

<!-- id: agents-composer/fork -->

A fork is a new agent with the conversation up to a point you pick. Use one to try another way, or to ask something on the side, while the first agent keeps its own conversation.

1. Point at the last reply of a turn that ended and click **Fork from here** under it. For an agent's newest finished turn, you can also press ⌘K and pick **Fork from here**.
2. Wait while the conversation copies. The button reads **Forking**, for up to a minute with a long one.
3. The fork opens beside the first agent, ready to type in. It's called "Fork of" and the first one's title, and has the same account, model, effort, mode and folder.

It costs nothing until you write. Your first message then makes it read the whole conversation again.

Where the copy ends, a line reads **Forked from** and the first agent's title. Click it to open that agent. Once that agent is deleted, the line only names it.

- Only the conversation is copied. The files are as they are now, not as they were at that point.
- Both agents work in the same folder, so they can get in each other's way. Let one finish before the other changes the same files.
- The first agent can be working, asleep or running in a terminal. Its sub-agents, queued messages and scheduled tasks stay with it.

You can fork agents on Claude Code and Codex, local models included. A sub-agent, the dispatcher, and an agent on Cursor or another CLI can't be forked. After an agent moved to another vendor, or started a new session for a scheduled task, only the turns since then can be. When a fork doesn't work, the reason shows under the reply.

On the phone, it's behind **More** under the reply. See [Phones](phones.md).

## Edit from one of your messages

<!-- id: agents-composer/rewind -->

Take an agent back to just before one of your messages, change the message and send it again. What came after it leaves the conversation, and the agent no longer knows about it.

1. Point at your message and click **Edit from here** under it. For your last message, you can also press ⌘K and pick **Edit from your last message**.
2. Read what the dialog says. It counts the replies and later messages that go, says which files go back, and lists what already happened and stays, such as commits, pushes, pull requests and commands. Click one, such as **14 commands**, to see each.
3. Check the files. A tick such as **Put 6 files back** is on when the agent's turns changed files nobody else did. Click **Show files** to see each one, and tick or untick any of them.
4. Click **Edit from here**. The message is back in the composer, with its pills and files, and nothing is sent. What you were typing stays, under the message.
5. Change it and send it.

**Which files go back.** The dialog lists every file that isn't as it was before your message, in three lists. Each file says what going back does to it, Changed, Added or Deleted, as on the Changes pane.

- **Only this agent changed these**: ticked. A file that none of the agent's edits names says "by a command, or by you", since an edit you made by hand during a turn looks the same as a command's.
- **Someone else may have changed these**: not ticked, each with why: changed since, changed while another agent worked here too, which it names, or can't tell whose. Tick one to put it back anyway.
- **MaxHQ never saved these**: files that look like a secret, are too large, are ignored by git or are in another repository. They can't be ticked.

A list names 200 files at most, and says how many more there are. Before it writes anything, MaxHQ saves the files as they are now, so **Undo** brings them back too. A file someone changes at the last moment stays as it is, and the dialog names it afterward, with why. When no file can go back, one line in the dialog says why, such as another agent working in the same checkout, a rebase under way, the checkout on another branch, Save files around each turn off, an agent in a container, or no copy from before the message. See [Devices and links](devices.md) for what's saved.

Where it went back, a line says when, how many replies and messages left the conversation, and how many files went back. While MaxHQ writes the files, the line says so. Click **Undo** there to bring it all back, files included. A file you changed since stays as it is, and MaxHQ names it. Undo takes the message out of the composer again too, unless you changed the text. If maxd stopped before the files were all back, the line says how many still wait, with **Finish** to put the rest back and **Undo**. Once you send a message, the line has **Open what was here before** instead, which opens the old conversation as a new agent.

- Commits stay, and so does anything a command did elsewhere. Files that went back show as uncommitted changes on top of the agent's commits. The agent is told so with your next message.
- The dialog names what still runs. On Claude Code and Cursor, going back stops what the agent left running, and on Codex it goes on.
- What you allowed for the agent's session only is asked again.
- Cursor, and other CLIs you add, can't go back. A new session gets the parts of the conversation that fit, and there's no **Open what was here before**.

The button is on the messages that started a turn, not on one you steered in or one that waits in the queue. It's grayed out while the agent works, waits for you, or runs on a device whose maxd needs an update, and says which. A sub-agent, the dispatcher and an agent you only watch in a terminal have none. When an agent can't go back to a message, the dialog says why.

**Edit from here or Fork from here?** Edit from here when the agent took a wrong turn and you don't need what came after: the same agent carries on. Fork from a reply when you want to keep both: a new agent starts with a copy, and this one stays as it is.

## Download a remote agent's files

<!-- id: agents-composer/download -->

A file an agent on another device shows you, as a file row, an attachment or a picture, has a download button, **Download to this Mac**. It reads Download to this PC on Windows and Download to this computer on Linux.

1. Click the download button. It shows how far it has got, and a click while it runs cancels it.
2. Once it's done, the button shows the file in Finder, File Explorer on Windows, or its folder on Linux.

Files land in a MaxHQ folder inside your Downloads folder. A download keeps going while you scroll away, pauses while the device's connection is down, and waits when this computer is short of room. One that fails says why, with a button to try again. An agent on this computer has no download buttons, since its files are already here.

## See what an agent changed

<!-- id: agents-composer/changes -->
<!-- covers: shortcut/show-the-agent-s-changes -->

Press ⇧⌘E to see the files that changed in an agent's git checkout, each with its diff, in a **Changes** pane.

The chip in the agent's header that counts them, such as **5 files**, opens it too, and so does **Show changes** in the header's **More** menu. The chip shows once something changed.

The top names the branch, what it's compared with, how many files and lines changed, and where the branch stands against the remote one it follows.

- **Not committed** shows what isn't in a commit yet, new files included.
- **Branch** shows everything the branch adds to the one it left, commits included. Pick another branch to compare with in the menu beside it.

- **One commit** shows what one of the branch's newest 100 commits changed. Its lines take no comments, since the files may have moved on.

Click a file to fold it. Each file has buttons to show it in MaxHQ, open it in an editor and **Copy path**. With many files, a list of their names at the side, or behind **Go to a file** in a narrow pane, takes you to one.

Tick **Viewed** on a file you're done with. It folds, the top counts how many you've viewed, and the tick goes when the agent changes the file again.

Two buttons at the top right change how the diffs look, for every pane, and MaxHQ remembers them:

- **Side by side** puts the old lines beside the new ones, in a pane that's wide enough.
- **Hide whitespace changes** leaves out lines that differ only in whitespace.

Press ⌘F to search the changes. It looks through every file's name and diff, also in files that are folded or further down, and Enter goes from match to match.

You can review with the keys alone, and the line at the bottom of the pane names them. The arrows move between files, Return folds one and V marks it as viewed. The right arrow goes into a file's lines, where the arrows go from line to line, with Shift to pick more of them. C opens a comment on them, and Esc goes back to the file. See [Keyboard shortcuts](shortcuts.md).

The pane reads again when you come back to it, when the agent changes a file and when its turn ends. **Refresh** reads it now.

To comment on lines for the agent:

1. Click a line number, or drag across several. With the keys, go to the lines and press C.
2. Type what you want and click **Comment**, or press ⌘⏎. Esc drops it.
3. When you have them all, click **Add to message**. They go in the agent's message as one pill that holds each comment with its file, its lines and your words. Click the pill to read them, and **Edit as text** to change them there. Nothing is sent until you send the message.

Comments wait in the pane, through a restart too, until you add or remove them, and so does one you're still writing. One whose lines changed in the meantime says so. An agent that runs in a terminal takes no messages from MaxHQ, so there's no **Add to message** for it.

A repository's own git settings can name programs git runs to show changes, and an agent can write those settings. The pane then lists them and waits. Click **Show the changes** only if you know them. MaxHQ asks again when one of them changes. In a container it doesn't ask.

A diff over 1,000 lines waits behind a button, and one over 512 KB isn't shown.

## Commit, push and open a PR

<!-- id: agents-composer/commit -->
<!-- covers: view/tour-commit -->

Click **Commit** at the top of an agent's **Changes** pane to commit its work yourself, without asking the agent.

1. Type the **Commit message**, or click **Draft** to have one written. It stays there until you commit, through a restart too.
2. Untick the files you want to leave out. They stay as they are. A file in conflict can't be ticked until you resolve it.
3. Click **Commit**, or press ⌘⏎. **Commit and push** pushes too, once the commit worked.

A commit takes each ticked file as it is on disk, whatever is staged. The command runs in a shell of its own in the agent's conversation, kept from the agent, and the pane shows it as it runs: what the repository's hooks print, and any question, such as a passphrase. If it fails, your message and ticks stay. When the agent switched to another branch since the pane showed its changes, nothing is committed or pushed, and the pane says so.

**Push** shows when the branch has commits to send. It goes to the remote branch yours follows. A branch that follows none, or follows the one it was made from, gets its own name on the remote. MaxHQ never force pushes. When the remote has commits yours doesn't, it says so instead. A push to a branch others start from, such as main, asks first.

**Open PR** shows once the branch has commits of its own, or **Open MR** on GitLab. Pick the branch it goes into, check the title and the description, tick **Draft** if it isn't ready, and click **Open PR** or press ⌘⏎. Return in the title goes on to the description. The pane shows what the branch adds to the one you picked. With commits still to push the button reads **Push and open PR** and does both. It opens under your name, through the sign-in that merges and approves for you. Without one, the button takes you to the sign-in, and nothing is pushed. The agent is linked to it, and its chip takes the button's place.

Esc closes either form and keeps what you wrote.

An agent that runs in a terminal or in a container can't commit this way. Commit in that terminal. In a container, **Ask the agent to commit** puts that in your message.

### Have the text drafted

**Draft** in the message field writes a commit message from the ticked files. In the pull request form **Draft text** writes the title and the description from the branch's commits. A file with changes that aren't committed stays out of it. You always read it first: nothing is committed or opened until you click the button that does it.

The first click asks who should write, and MaxHQ keeps your answer:

- **The model in macOS**: free, and nothing leaves your Mac. It goes by what the agent said when it finished, since it can't tell what a change is for from the code alone. If the agent hasn't said anything yet, it says so and writes nothing. It writes one line. It needs Apple silicon, macOS 26 and Apple Intelligence.
- **The agent's own account**: one short run of the smallest model of the account the agent works on, Claude Code or Codex. It counts toward your plan. An agent on a model server uses that server.
- **A model server** you set up. A cloud service costs credits.

To change it later, open Settings and pick one under **Drafts of commit messages** in the **Composer** card.

- **Undo**, or ⌘Z, brings back what you had typed. **Try again** writes another. Typing stops a draft that's on its way.
- The model reads the names of the files, the lines that say most, the branch's name, the repository's last subjects and the end of the agent's last reply. A file that looks like it holds a secret, such as `.env` or a key, gives only its name. A password, key or token anywhere else is hidden before the model reads it.
- It follows the prefixes and the language of your last commits. Lines that credit a tool or a model, and sign-offs, are taken out.

On the phone you type the text yourself for now.

## Fold the steps of a finished turn

<!-- id: agents-composer/folded-turns -->
<!-- covers: settings/in-conversation -->

A long turn can fold into one line once it ends, such as **Worked for 6 min · 24 steps**, so you see your message and the answer. It's off at first. Open Settings, then **Chat**, and pick one under **Steps of a finished turn** in the **In the conversation** card. On the phone, it's under **In the conversation** in Settings.

- **Show all steps** keeps every step where it is.
- **Fold steps** folds tool calls and thinking. What the agent wrote stays.
- **Only the answer** folds what the agent wrote on the way too, except its reply to a message you sent while it worked.

Click the line to see the steps, and again to fold them. Find, a quote, a search result and any other jump to a folded step open it by themselves.

These never fold: the turn that runs now, anything that still runs or waits on you, a request that closed without your answer, your messages and answers, errors and notices, plans, a to-do list with something left on it, files, visuals and pages the agent sent, sub-agents, agents it started or moved, and the lines of a fork, a rewind and a move. A step that failed stays unless the same thing worked later, such as the same tests. The line counts the failures it folded, as in **2 failed**, and a search that found nothing is one of those. A turn without an answer shows everything, and one you stopped does until you send the next message.

A turn that ends while you read further up, or while you have one of its steps open, folds once you scroll back to the end.

## See which files a turn edited

<!-- id: agents-composer/turn-edits -->

A turn that edited files says so where it ends, next to how long it worked, such as **Edited 3 files** with the lines added and removed. A turn you stopped, and any turn of Cursor's, has it on a line of its own.

1. Click it for the list of files. Each shows once, however often the agent edited it.
2. Click a file for what the turn did to it, one edit after the other.
3. **Show changes**, under the list, opens the **Changes** pane. The phone has the line and the list, without that button.

It counts what the agent's edit tools did, so files that only a command changed aren't in it. Edits that failed or that you turned down don't count. A sub-agent with a conversation of its own has its edits there. **Edited at least 3 files** means the start of the turn hasn't loaded yet. Scroll up to load it.

To hide the line, open Settings, then **Chat**, and turn off **Files a turn edited** in the **In the conversation** card. On the phone, it's under **In the conversation** in Settings.

## Open an agent's folder in an editor

<!-- id: agents-composer/open-in -->
<!-- covers: settings/open-in -->

Open the folder an agent works in with **Open in** in its header. **MaxHQ** opens it right here, beside your agents, on any device and in any container. See [Edit files in MaxHQ](#edit-files-in-maxhq). Cursor and VS Code open it too, even in a container on another device.

To choose the editor, open Settings, then **Chat**, and pick a **Default editor** in the **Open in** card:

- **Last used** opens the one you used last, and **MaxHQ** until you pick another.
- **MaxHQ**, **Cursor** or **VS Code** always opens that one.
- **None** hides the buttons.

The same editor opens files from file rows. With MaxHQ, a path in a message opens there too, at its line. Pictures, PDFs, 3D models and files outside the folder open in the file viewer.

## Edit files in MaxHQ

<!-- id: agents-composer/editor -->
<!-- covers: settings/file-editor -->

Click **Open in MaxHQ** in an agent's header. Its files show in a column beside the sidebar, where its sub-agents otherwise are, and a file you click opens beside the agent. Close the column with its arrow or `⌘B`, and the sub-agents come back.

- One click shows a file in a tab in italics, which the next file takes over. A double click, a change to the file or moving its tab keeps it.
- The three icons on top are the **Explorer**, **Search** and **Source control**. Source control lists what changed since the last commit, and a click shows a file's changes, which you can edit. Commit, Push and Open PR are in the **Changes** pane, behind the button on top.
- In the Explorer, right-click for a new file or folder, Rename, Delete and the path to copy. On this Mac, **Reveal in Finder** shows the file there. A name such as `src/new/file.ts` makes its folders too. Drag a file to move it, or onto a message to attach it. **Undo** brings back what you deleted.
- Names git ignores are gray. A lock marks a file that looks like it holds a secret. It opens once you click **Show it**, and Search leaves it out.
- `⌘P` goes to a file by its name, and `⇧⌘F` searches the text of all of them.

A dot on a tab says the file isn't saved. `⌘S` saves it, and closing it asks. So does closing the window, quitting MaxHQ and an update that restarts it, with one list of every file. Changes you haven't saved don't last through a restart of the app. Deleting an agent asks about its files too. When it was deleted from another device, a tab with text you haven't saved stays, and **Copy its text** takes it along. A save keeps who may read, write and run a file, but not its Finder tags or an access list of its own.

Files stay with the folder you opened. When the agent goes to another worktree, or its worktree is removed, the Explorer says **These files are in another folder now**, and nothing you typed is saved there. **Try again** opens the other folder. A file you changed then asks first, as when you both changed the same lines.

**An agent works in the same files.** What it writes shows in the file you have open as it happens, and fades from its color.

- When you both changed other lines, both changes stay and nothing asks.
- When you both changed the same lines, a bar over the file asks. **Compare** shows both, **Keep mine** keeps your text for you to save, and **Take theirs** brings in the agent's. `⌘Z` takes that back.
- Its name over the file, with two arrows, steps through what it changed there. Click the name to go to that edit in its conversation.

Bars in the margin mark lines that differ from the last commit. Click one to see what was there, and **Revert these lines** to put it back.

Select lines and click **Ask**, or press `⌘I`, to put them in the agent's message. **Comment** keeps your words on them, and **Add to message** at the bottom sends all your comments together.

The **Editor** card in Settings, **Chat**, sets how it looks and saves:

- **Save by itself**: when you say so, which is how it starts, a second after you stop typing, or when you leave the file. Agents see your change once it's saved.
- **Text size** and **Tab size**. A file's own indents win over the tab size, and the line under a file changes it for that file.
- **Wrap long lines** and the **Minimap**, the small picture of the file at its right.

The device needs a maxd that opens files. An older one says to update it. A file larger than 8 MB doesn't open here. The phone has no editor.

## Let an agent show you things

<!-- id: agents-composer/tools-show -->
<!-- covers: tool/send_attachments tool/open_file tool/show_visual tool/read_agent -->

MaxHQ gives each agent a few tools of its own. These need no permission.

- **Send attachments** shows you files in the conversation, such as a screenshot.
- **Open a file** opens a file in MaxHQ's file viewer.
- **Show a visual** shows a web page, such as a chart, diagram or mockup.
- **Read an agent** reads another agent's conversation, such as one you attached to your message as a pill. While the device's **Other agents** card allows reading, as it does by default, it reads any agent **List agents** names.

Claude Code and Cursor see these tools in an MCP server named maxhq, and a Cursor agent in a container has none. Codex sees them with a maxhq_ prefix, such as maxhq_open_file. When that server fails, or another MCP server of the agent does, a card in its conversation says so. See [Troubleshooting](troubleshooting.md). Agents also read a short text on when to use them and how to write a reply you can click. **Replies** in a device's **New agents** card turns that off. See [Devices and links](devices.md).

## Let an agent run other agents

<!-- id: agents-composer/tools-run-agents -->
<!-- covers: tool/list_targets tool/list_agents tool/start_agent tool/send_agent tool/wait_agent tool/interrupt_agent tool/move_agent -->

An agent can start and manage other agents, and lease test devices, once you allow it. Until then it asks you on a card in its feed each time. Open its **More** menu and pick **Agent access**, which also sets which agents it can reach and which test devices it may lease. A device whose maxd is older says **Allow to run agents**, and later **Change what it can run**. See [Permissions](permissions.md).

With the permission, the agent gets these tools:

- **List where agents can start**: devices, vendors, accounts, workspaces and models.
- **List agents** and **Start an agent**.
- **Message an agent** and **Wait for agents**, for up to 55 minutes.
- **Stop an agent**.
- **Move an agent to another device**, once you approve the move. Every agent may ask to move itself, also without the permission.

**List where agents can start**, **List agents** and **Wait for agents** only read, so they need no permission while the **Other agents** card in Settings, under **Permissions**, allows reading for the device, as it does by default.

In the sidebar, the agents an agent starts sit under it, one step further in for each level, with a faint line down the side. Once it has started more than two, they fold into one row such as **6 started, 1 working**. Click that row, or press Return or Space on it, to open or close it. An agent that needs you, has failed, or that you have open or picked keeps its own row.

Settling an agent also settles the agents it started, and the ones they started, whether you settle it or **Auto-settle after** does. MaxHQ leaves out any that is working, needs you, has failed, is pinned or snoozed, or has work in its worktree that isn't saved yet. Those stay in the inbox. Unsettling the agent brings back only the ones that settled with it.

Settings, then **Permissions**, sets what new permissions allow, such as how deep agents may nest and how many run at once.

## Let an agent schedule tasks

<!-- id: agents-composer/tools-tasks -->
<!-- covers: tool/schedule_task tool/list_tasks tool/delete_task tool/run_task_now -->

An agent allowed to run agents can also set up work that starts later on its own.

- **Schedule a task** runs a prompt with nobody watching: once, on a timer, when a webhook gets a request, or when a GitHub repository has new events. It can propose a command that runs first, so an agent starts only when there's work. You read the exact command on the task's card, and nothing runs before you approve it.
- **List scheduled tasks** shows the ones there are.
- **Delete a scheduled task** removes one.
- **Run a scheduled task now** starts one at once.

You can see and change scheduled tasks in Settings, under **More**, in **Scheduled tasks**.

## Let an agent work with pull requests

<!-- id: agents-composer/tools-pull-requests -->
<!-- covers: tool/link_pull_request tool/unlink_pull_request tool/list_pull_requests tool/watch_pull_request tool/unwatch_pull_request -->

Agents can tie themselves to pull requests and follow them, with no permission needed.

- **Link a pull request** ties a pull request to the agent, and **Unlink a pull request** undoes it. You can also pick **Link a pull request** in the agent's **More** menu.
- **List your pull requests** lists the ones linked to the agent, with each one's state and checks.
- **Watch a pull request** wakes the agent when checks fail, all checks pass, comments or reviews arrive, or the pull request conflicts.
- **Stop watching a pull request** ends that.

In a GitLab project the same tools work on merge requests, and the **More** menu reads **Link a merge request**.

## Let an agent test on a leased machine

<!-- id: agents-composer/tools-test-machines -->
<!-- covers: tool/list_test_hosts tool/lease_open tool/lease_run tool/lease_screenshot tool/lease_install tool/lease_pair tool/lease_close -->

An agent can borrow a test machine, such as an iOS Simulator, an Android emulator, a Linux container or a macOS VM, once you allow the kinds it may lease.

- **List test hosts** shows which kinds each device offers.
- **Lease a test machine** starts one for the agent.
- **Run a command on a leased machine** and **Screenshot a leased machine** drive it. On a Simulator or emulator, the run tool also presses keys, such as Backspace ten times, Cmd+Z or Shift+Left, and turns the screen to portrait or landscape or says which way it is.
- **Install an app on a leased machine** installs an .app or .ipa on a Simulator, an .apk on an emulator, or any file or folder on Linux, up to 4 GiB.
- **Pair the app on a leased Simulator with a test MaxHQ** starts an empty MaxHQ next to an iOS Simulator in the macOS VM and gives the agent its pairing code. The agent can then test the MaxHQ app without reaching your own devices. That MaxHQ listens only inside the VM and stops when the lease ends. The Mac's own Simulator can't do this.
- **End a lease** gives the machine back.

## Let an agent keep notes

<!-- id: agents-composer/tools-notes -->
<!-- covers: tool/list_notes tool/read_note tool/create_note tool/edit_note -->

Agents can read and write the notes of the project they work in, with no permission needed. An agent in a container asks you once first, since the notes are shared outside it. An agent in Plan only mode reads them but can't change them.

- **List notes** lists the project's notes.
- **Read a note** reads one.
- **Create a note** adds one.
- **Edit a note** changes one.

To point an agent at a note, type `@` in the composer and pick it. See [Notes](notes.md).
