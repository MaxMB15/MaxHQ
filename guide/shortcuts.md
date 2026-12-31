<!--
SPDX-License-Identifier: MIT
Copyright (c) 2026 Max Boksem
-->

# Keyboard shortcuts

Every key MaxHQ listens for, by group, and how to see the list in the app. The keys here are a Mac's.

## See every shortcut

<!-- id: shortcuts/list -->
<!-- covers: settings/shortcuts -->

Press `⌘/`, Show keyboard shortcuts, to see the list over any view. Settings has the same list on its Keyboard shortcuts page.

- The groups are General, Agents, Sidebar, Inbox, Panes, Editor, Changes, Find, Composer and Notes. Other holds a key that has no words yet.
- A key marked Projects only works only in projects mode.
- Off a Mac, `⌘` reads Ctrl, `⌥` reads Alt, `⇧` reads Shift, `⏎` reads Enter, and the arrows read Up and Down. So `⇧⌘D` is `Ctrl+Shift+D` there.
- Show or hide the terminal panel holds Control everywhere: `` ⌃` ``. So does the key that goes through your agents, `⌃Tab`.

## Change a shortcut

<!-- id: shortcuts/change -->
<!-- covers: settings/shortcuts -->

1. Open the list with `⌘/`, or the Keyboard shortcuts page in Settings.
2. Press the shortcut's key in the list. It reads Press the new keys….
3. Press the new keys. Hold Control, Option or Command with a letter, a digit or a punctuation key. `Esc` keeps the old one, and Backspace takes the key off.

- A key that MaxHQ or the system already uses says by name what for. The shortcut you gave it to takes it first.
- The arrow beside a key you changed brings its own back, and Reset all brings back every one.
- Your keys are kept on this computer. The menus, the tooltips and the command palette show them at once.
- Enter, Esc, the arrows, the numbers and the keys the composer types with stay as they are. The other keys for copy, cut and paste have their own card in Settings, Keyboard.
- A command you save for a project can have a key too, set in the project's settings. It works for the agent you're looking at, and any key of MaxHQ's own comes first. See [Projects and workspaces](projects.md).

## General

<!-- id: shortcuts/general -->
<!-- covers: settings/shortcuts shortcut/open-the-command-palette shortcut/show-keyboard-shortcuts shortcut/open-settings shortcut/copy-with-formatting shortcut/cut-with-formatting shortcut/paste-with-formatting shortcut/make-the-interface-larger shortcut/make-the-interface-smaller shortcut/put-the-interface-back-to-its-usual-size shortcut/go-to-the-header-the-sidebar-or-the-main-area-or-back-with-shift -->

General keys work in any view. `⌘C`, `⌘X` and `⌘V` copy, cut and paste raw text. The keys that keep formatting hold Control on every system. The Keyboard card in Settings changes them, and can swap the two. See [Settings](settings.md).

| What it does                                                       | Keys  |
| ------------------------------------------------------------------ | ----- |
| Open the command palette                                           | `⌘K`  |
| Show keyboard shortcuts                                            | `⌘/`  |
| Open settings                                                      | `⌘,`  |
| Copy with formatting                                               | `⌃⇧C` |
| Cut with formatting                                                | `⌃⇧X` |
| Paste with formatting                                              | `⌃⇧V` |
| Make the interface larger                                          | `⌘+`  |
| Make the interface smaller                                         | `⌘-`  |
| Put the interface back to its usual size                           | `⌘0`  |
| Go to the header, the sidebar or the main area, or back with Shift | `F6`  |

Off a Mac, a terminal keeps Ctrl+K for its shell, so there the palette opens with `Ctrl+Shift+K`. In the palette, `↑` and `↓` move through the list, `⏎` opens a line, `⌘⏎` opens an agent, a message or a note in a split, and `Esc` closes it. See [Getting started](getting-started.md).

## Agents

<!-- id: shortcuts/agents -->
<!-- covers: settings/shortcuts shortcut/new-agent shortcut/open-the-next-agent-waiting-on-you shortcut/start-the-agent-in-the-new-agent-form shortcut/send-the-picked-answer-on-a-card-that-waits-on-you shortcut/pick-that-answer-on-a-card-that-waits-on-you shortcut/go-through-the-agents-you-opened-last-while-you-hold-it-or-back-with-shift -->

`⌘N` starts a new agent, and `⌘J` opens the next agent waiting on you. A card that waits on you takes keys while it has focus, and it gets the focus when you go to its pane. It takes them at once after `⌘J`, and otherwise after half a second, so a key you meant for something else never answers it.

In the forms that open a pull request, make a scheduled task or an access key, change Agent access or take a conversation back, `⏎` in a field only goes on to the next one, and `⌘⏎` sends the form.

| What it does                                                                | Keys       |
| --------------------------------------------------------------------------- | ---------- |
| New agent                                                                   | `⌘N`       |
| Open the next agent waiting on you                                          | `⌘J`       |
| Start the agent, in the New agent form                                      | `⌘⏎`       |
| Go through the agents you opened last while you hold it, or back with Shift | `⌃Tab`     |
| Send the picked answer, on a card that waits on you                         | `⏎`        |
| Pick that answer, on a card that waits on you                               | `1` to `9` |

- On a card, a number picks the answer that shows it and `⏎` sends the one marked `⏎`, so a number alone never answers. An approval starts on Allow once. A card that asks for access, consent or a move starts with none picked.
- Hold `⌃` and press Tab again to go further back, and let go to open the agent. Shift goes the other way and `Esc` stays where you are. A quick press goes to the agent you were on before.

With an agent's conversation in focus, not its composer, `⌥↑` and `⌥↓` step to your prompt before or after. The list in the app doesn't show this key yet. See [Agents and the composer](agents-composer.md).

## Sidebar

<!-- id: shortcuts/sidebar -->
<!-- covers: settings/shortcuts shortcut/show-or-hide-the-sidebar shortcut/filter-the-agents shortcut/open-the-first-agent-the-filter-shows shortcut/clear-the-filter-then-leave-it shortcut/resize-the-sidebar-on-its-edge-with-focus shortcut/move-between-the-agents-on-an-agent-with-focus shortcut/open-the-agent-on-an-agent-with-focus -->

`⌘B` shows or hides the sidebar, and `⌥⌘F` filters its agents. The arrows move between agents once one has focus.

| What it does                                    | Keys    |
| ----------------------------------------------- | ------- |
| Show or hide the sidebar                        | `⌘B`    |
| Filter the agents                               | `⌥⌘F`   |
| Open the first agent the filter shows           | `⏎`     |
| Clear the filter, then leave it                 | `Esc`   |
| Resize the sidebar, on its edge with focus      | `←` `→` |
| Move between the agents, on an agent with focus | `↑` `↓` |
| Open the agent, on an agent with focus          | `⏎`     |

## Inbox

<!-- id: shortcuts/inbox -->
<!-- covers: settings/shortcuts shortcut/settle-and-go-to-the-next-agent-waiting-or-settle-the-picked-ones shortcut/pin-or-unpin-the-chosen-agents shortcut/undo-the-last-change-while-its-notice-shows -->

`⇧⌘S` settles an agent and goes to the next one waiting. `⌘Z` undoes the last change while its notice shows.

| What it does                                                       | Keys  |
| ------------------------------------------------------------------ | ----- |
| Settle and go to the next agent waiting, or settle the picked ones | `⇧⌘S` |
| Pin or unpin the chosen agents                                     | `⇧⌘P` |
| Undo the last change, while its notice shows                       | `⌘Z`  |

## Panes

<!-- id: shortcuts/panes -->
<!-- covers: settings/shortcuts shortcut/move-to-the-pane-on-that-side shortcut/next-tab shortcut/previous-tab shortcut/show-the-tab-at-that-place-9-for-the-last shortcut/split-right shortcut/split-down shortcut/maximize-or-restore-the-pane shortcut/close-the-tab shortcut/reopen-the-last-closed-tab shortcut/show-the-agent-s-changes shortcut/go-to-a-file shortcut/search-in-files shortcut/show-or-hide-the-terminal-panel shortcut/jump-to-the-previous-or-next-command-in-a-terminal -->

`⌘D` splits the pane right and `⇧⌘D` splits it down. These keys work only in projects mode, except Reopen the last closed tab, which works everywhere.

| What it does                                        | Keys                    |
| --------------------------------------------------- | ----------------------- |
| Move to the pane on that side                       | `⌥⌘←` `⌥⌘→` `⌥⌘↑` `⌥⌘↓` |
| Next tab                                            | `⇧⌘]`                   |
| Previous tab                                        | `⇧⌘[`                   |
| Show the tab at that place, 9 for the last          | `⌘1` to `⌘9`            |
| Split right                                         | `⌘D`                    |
| Split down                                          | `⇧⌘D`                   |
| Maximize or restore the pane                        | `⇧⌘M`                   |
| Close the tab                                       | `⇧⌘W`                   |
| Reopen the last closed tab                          | `⇧⌘T`                   |
| Show the agent's changes                            | `⇧⌘E`                   |
| Go to a file                                        | `⌘P`                    |
| Search in files                                     | `⇧⌘F`                   |
| Show or hide the terminal panel                     | `` ⌃` ``                |
| Jump to the previous or next command, in a terminal | `⌘↑` or `⌘↓`            |

Off a Mac, jump between commands with `Ctrl+Shift+Up` or `Ctrl+Shift+Down`.

## Editor

<!-- id: shortcuts/editor -->
<!-- covers: settings/shortcuts shortcut/save-the-file shortcut/save-every-file shortcut/close-the-file shortcut/show-or-hide-the-files-beside-the-panes shortcut/go-to-the-explorer shortcut/go-to-source-control shortcut/open-the-file-beside-itself shortcut/ask-an-agent-about-the-selected-lines shortcut/back-to-where-you-were shortcut/forward-again shortcut/select-the-next-one-like-it shortcut/select-every-one-like-it shortcut/comment-the-lines-out-or-in-again shortcut/replace-in-the-file shortcut/move-the-lines-up-or-down shortcut/add-a-cursor-above-or-below shortcut/go-to-a-line shortcut/have-tab-move-on-instead-of-indenting-or-indent-again -->

These work while you're in a file you opened in MaxHQ, or in the column of files beside it. There they come before the app's own, so `⌘W` closes the file and `⌘D` selects the next match instead of splitting the pane. `⌘K`, `⌘J`, `⌘N` and the keys for tabs and panes stay the app's. See [Agents and the composer](agents-composer.md#edit-files-in-maxhq).

| What it does                                           | Keys          |
| ------------------------------------------------------ | ------------- |
| Save the file                                          | `⌘S`          |
| Save every file                                        | `⌥⌘S`         |
| Close the file                                         | `⌘W`          |
| Show or hide the files beside the panes                | `⌘B`          |
| Go to the Explorer                                     | `⇧⌘E`         |
| Go to Source control                                   | `⇧⌃G`         |
| Open the file beside itself                            | `⌘\`           |
| Ask an agent about the selected lines                  | `⌘I`          |
| Back to where you were                                 | `⌃-`          |
| Forward again                                          | `⇧⌃-`         |
| Select the next one like it                            | `⌘D`          |
| Select every one like it                               | `⇧⌘L`         |
| Comment the lines out, or in again                     | `⌘/`          |
| Replace in the file                                    | `⌥⌘F`         |
| Move the lines up or down                              | `⌥↑` `⌥↓`     |
| Add a cursor above or below                            | `⌥⌘↑` `⌥⌘↓`   |
| Go to a line                                           | `⌃G`          |
| Have Tab move on instead of indenting, or indent again | `⌃⇧M`         |

`⌃Tab` goes through the files you were in last while you hold it, as it does through your agents elsewhere. In the Explorer, `⏎` renames, `⌘↓` opens, `Space` looks and `⌘⌫` deletes.

## Changes

<!-- id: shortcuts/changes -->
<!-- covers: settings/shortcuts shortcut/go-from-file-to-file-on-a-file-s-name shortcut/go-into-the-file-s-lines-on-a-file-s-name shortcut/mark-the-file-as-viewed-on-a-file-s-name shortcut/go-from-line-to-line-in-a-file-s-lines shortcut/pick-more-lines-in-a-file-s-lines shortcut/comment-on-the-lines-in-a-file-s-lines shortcut/back-to-the-file-s-name-in-a-file-s-lines -->

These work in an agent's Changes pane, on the file or the lines that have focus, and the pane names them at its bottom while they do. See [Agents and the composer](agents-composer.md).

| What it does                               | Keys               |
| ------------------------------------------ | ------------------ |
| Go from file to file, on a file's name     | `↑` `↓`            |
| Go into the file's lines, on a file's name | `→`                |
| Mark the file as viewed, on a file's name  | `V`                |
| Go from line to line, in a file's lines    | `↑` `↓` or `K` `J` |
| Pick more lines, in a file's lines         | `⇧↑` `⇧↓`          |
| Comment on the lines, in a file's lines    | `C` or `⏎`         |
| Back to the file's name, in a file's lines | `Esc`              |

## Find

<!-- id: shortcuts/find -->
<!-- covers: settings/shortcuts shortcut/find-in-the-conversation shortcut/next-or-previous-match shortcut/close-find -->

`⌘F` finds words in the conversation of the agent in view, in its Changes pane, or in the terminal that has focus. Off a Mac, Find in the terminal is `Ctrl+Shift+F`, since Ctrl+F belongs to the shell there. These keys work only in projects mode.

| What it does             | Keys        |
| ------------------------ | ----------- |
| Find in the conversation | `⌘F`        |
| Next or previous match   | `⏎` or `⇧⏎` |
| Close find               | `Esc`       |

## Composer

<!-- id: shortcuts/composer -->
<!-- covers: settings/shortcuts shortcut/send-or-queue-while-the-agent-works shortcut/send-at-once-to-steer-the-agent shortcut/dictate-or-hold-it-while-you-talk shortcut/new-line shortcut/edit-the-last-queued-message-from-an-empty-composer shortcut/bring-back-an-earlier-message-with-the-caret-at-the-start shortcut/stop-the-agent-s-turn shortcut/attach-files -->

`⏎` sends a message and `⇧⏎` starts a new line. While the agent works, `⏎` queues the message and `⌘⏎` sends it at once to steer.

| What it does                                                     | Keys         |
| ---------------------------------------------------------------- | ------------ |
| Send, or queue while the agent works                             | `⏎`          |
| Send at once to steer the agent                                  | `⌘⏎`         |
| Dictate, or hold it while you talk (on a Mac with Apple silicon) | `⇧⌘L`        |
| New line                                                         | `⇧⏎` or `⌥⏎` |
| Edit the last queued message, from an empty composer             | `↑`          |
| Bring back an earlier message, with the caret at the start       | `↑` or `↓`   |
| Stop the agent's turn                                            | `⌘.`         |
| Attach files                                                     | `⌘U`         |

Set While an agent works, Enter to Steer, in the Composer card under Chat in Settings, and the two swap: `⏎` sends, or steers while the agent works, and `⌘⏎` queues until the agent finishes.

## Notes

<!-- id: shortcuts/notes -->
<!-- covers: settings/shortcuts shortcut/move-the-lines-up-or-down-in-a-note shortcut/copy-the-lines-up-or-down-in-a-note -->

In a note, `⌥↑` and `⌥↓` move the lines with the caret or the selection. Add `⇧` to copy them instead.

| What it does                         | Keys           |
| ------------------------------------ | -------------- |
| Move the lines up or down, in a note | `⌥↑` or `⌥↓`   |
| Copy the lines up or down, in a note | `⌥⇧↑` or `⌥⇧↓` |
