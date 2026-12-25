// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Whether a step failed, and what it tried, so a later step that did the
// same and worked says the agent got past it. A command tries each program
// it runs with the first word after it, such as "cargo test", whatever its
// flags. One that only looks around tries nothing: a search that finds
// nothing fails too, and nobody needs to hear of it.
//
// It reads a command the way it's mostly written, not as a shell does. In
// doubt two commands count as different, so a failure shows rather than not.

import type { TimelineItem } from "../bindings";
import { perSource } from "../lib/per-source";
import { words } from "../terminal/commands";
import { programOf } from "../terminal/shell";

/** Whether a step failed, by its status or, for a command, how it exited. */
export const stepFailed = (item: TimelineItem): boolean =>
	item.status === "failed" ||
	(item.kind === "command" && item.exit_code !== null && item.exit_code !== 0);

/** Programs that only look, and what a shell does by itself. */
const LOOKS = words(`
	[ [[ awk cat cd cmp cut date diff echo egrep export false fd fgrep file find grep head jq less
	ls printf pwd rg set sleep sort stat tail test tr tree true uniq wait wc which
`);

/** What can stand in front of a program. */
const BEFORE = words("! ( { command do else env exec if nohup sudo then time until while");

// Quoted text can hold anything, a pipe too, and a folder given with -C is
// where a command runs, not what it does.
const plain = (command: string): string =>
	command.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""').replace(/\s-C\s+\S+/g, " ");

const triedIn = (command: string): string[] =>
	plain(command)
		.split(/&&|\|\|?|;|\n/)
		.flatMap((part) => {
			const said = part.trim().split(/\s+/);
			const from = said.findIndex((word) => !BEFORE.has(word) && !/^\w+=/.test(word));
			const program = programOf(said[from] ?? "");
			if (program === "" || LOOKS.has(program)) return [];
			const first = said.slice(from + 1).find((word) => !/^[-+]/.test(word)) ?? "";
			return [`${program} ${first}`.trim()];
		});

// Read once for each version of the item, as a script can be long.
const commandTries = perSource((item: Extract<TimelineItem, { kind: "command" }>) =>
	triedIn(item.command)
);

/** What a step tried to do, and nothing for one that only looked. */
export const triesOf = (item: TimelineItem): readonly string[] => {
	switch (item.kind) {
		case "command":
			return commandTries(item);
		case "file_change":
			return item.changes.length > 0
				? item.changes.map((change) => `edit ${change.path}`)
				: ["edit"];
		case "tool_call":
			return [`call ${item.server ?? ""}:${item.name}`];
		case "web":
			return [item.action];
		default:
			return [];
	}
};
