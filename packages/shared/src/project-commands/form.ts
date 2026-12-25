// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The list of a project's commands as its settings edit it: rows you add,
// change, move and take out, which the device gets only on Save. What it
// offers comes from the files in the project's folder there and from the
// lists its other devices keep. An offer goes in the list as a row you can
// read and change, and is no command before you save it.

import { useEffect, useState } from "react";

import {
	type DeviceId,
	type FoundCommand,
	MAX_PROJECT_COMMANDS,
	type ProjectCommand,
	type ProjectId,
} from "../bindings";
import type { Note } from "../data/failure";
import type { DataSource } from "../data/source";
import { t } from "../i18n";
import { useAction } from "../lib/use-action";
import { projectDevices } from "../settings/project";
import { worktreeFolderOn } from "../settings/worktrees";
import type { ViewState } from "../view/replica";
import { deviceName } from "../view/select";

import { commandsOn, keepsCommands } from "./saved";

/** One row, with an ID that lasts while the form does. */
export type CommandRow = Required<ProjectCommand> & { readonly id: number };

/** What a save sends for the rows. Blank ones that never got a word are left out. */
export const commandsOf = (rows: readonly CommandRow[]): ProjectCommand[] =>
	rows
		.filter((row) => row.name.trim() !== "" || row.command.trim() !== "")
		.map(({ name, command, keeps_running, key }) => ({
			name: name.trim(),
			command: command.trim(),
			...(keeps_running ? { keeps_running } : {}),
			...(key ? { key } : {}),
		}));

/** Whether two lists say the same. */
export const sameCommands = (
	a: readonly ProjectCommand[],
	b: readonly ProjectCommand[]
): boolean => {
	const whole = (list: readonly ProjectCommand[]) =>
		JSON.stringify(
			list.map(({ name, command, keeps_running, key }) => [
				name,
				command,
				keeps_running ?? false,
				key ? [key.code, key.control, key.alt, key.shift, key.meta] : null,
			])
		);
	return whole(a) === whole(b);
};

/**
 * What to offer besides `rows`: what the folder's files have, then what the
 * project's other devices keep, each command line once and none that's in
 * the list.
 */
export const offersFor = (
	view: ViewState,
	project: ProjectId,
	device: DeviceId,
	found: readonly FoundCommand[],
	rows: readonly ProjectCommand[]
): FoundCommand[] => {
	const elsewhere = projectDevices(view, project)
		.filter((other) => other !== device)
		.flatMap((other) =>
			commandsOn(view, project, other).map((command) => ({
				command,
				from: deviceName(view, other),
				runs: null,
				more: false,
			}))
		);
	const seen = new Set(rows.map(({ command }) => command.trim()));
	return [...elsewhere, ...found].filter(({ command: { command } }) => {
		if (seen.has(command)) return false;
		seen.add(command);
		return true;
	});
};

/** The form over what one device keeps for the project. */
export type CommandsForm = {
	/** Whether the device has the project in a folder, where a command can run. */
	readonly shows: boolean;
	/** Whether the device's `maxd` keeps commands. */
	readonly knows: boolean;
	readonly rows: readonly CommandRow[];
	/** Adds a row, blank or from an offer, unless the list is full. */
	readonly add: (command?: ProjectCommand) => void;
	readonly change: (id: number, change: Partial<Omit<CommandRow, "id">>) => void;
	/** Moves a row one place up or down. */
	readonly move: (id: number, by: -1 | 1) => void;
	readonly remove: (id: number) => void;
	readonly full: boolean;
	readonly offers: readonly FoundCommand[];
	readonly changed: boolean;
	readonly busy: boolean;
	readonly note: Note | null;
	readonly save: () => Promise<void>;
};

let made = 0;

const rowOf = (command: ProjectCommand): CommandRow => ({
	name: command.name,
	command: command.command,
	keeps_running: command.keeps_running ?? false,
	key: command.key ?? null,
	id: ++made,
});

/** What the folder's files offer, once its device has said. None while it can't. */
const useFound = (
	source: Pick<DataSource, "findProjectCommands">,
	device: DeviceId,
	path: string | null
): readonly FoundCommand[] => {
	const [found, setFound] = useState<{ at: string; list: readonly FoundCommand[] } | null>(null);
	const at = path === null ? null : `${device}\n${path}`;
	useEffect(() => {
		if (at === null || path === null) return;
		let live = true;
		void source.findProjectCommands(device, path).then(
			(result) => {
				if (live && result.status === "ok" && result.data.status === "commands_found")
					setFound({ at, list: result.data.found });
			},
			// A device that's away offers nothing, and typing one still works.
			() => {}
		);
		return () => {
			live = false;
		};
	}, [source, device, path, at]);
	return found !== null && found.at === at ? found.list : [];
};

/** The form for a project's commands on one device. `live` says whether it answers now. */
export const useCommandsForm = (
	source: Pick<DataSource, "findProjectCommands" | "setProjectCommands">,
	view: ViewState,
	project: ProjectId,
	device: DeviceId,
	live: boolean
): CommandsForm => {
	const kept = commandsOn(view, project, device);
	const from = JSON.stringify(kept);
	// The rows for what the device keeps, made again once it keeps something new.
	const [edit, setEdit] = useState(() => ({ rows: kept.map(rowOf), from }));
	const now = edit.from === from ? edit : { rows: kept.map(rowOf), from };
	if (now !== edit) setEdit(now);
	const { rows } = now;
	const { busy, note, setNote, run } = useAction();
	const folder = worktreeFolderOn(view, project, device);
	const knows = keepsCommands(view, device);
	const found = useFound(source, device, live && knows ? (folder?.path ?? null) : null);

	const change = (next: readonly CommandRow[]) => {
		setNote(null);
		setEdit({ rows: [...next], from });
	};
	const list = commandsOf(rows);
	const changed = !sameCommands(list, kept);
	return {
		shows: folder !== null,
		knows,
		rows,
		add: (command = { name: "", command: "" }) => {
			if (rows.length < MAX_PROJECT_COMMANDS) change([...rows, rowOf(command)]);
		},
		change: (id, to) => change(rows.map((row) => (row.id === id ? { ...row, ...to } : row))),
		move: (id, by) => {
			const at = rows.findIndex((row) => row.id === id);
			const [row, other] = [rows[at], rows[at + by]];
			if (!row || !other) return;
			change(rows.map((one) => (one === row ? other : one === other ? row : one)));
		},
		remove: (id) => change(rows.filter((row) => row.id !== id)),
		full: rows.length >= MAX_PROJECT_COMMANDS,
		offers: offersFor(view, project, device, found, rows),
		changed,
		busy,
		note,
		save: async () => {
			if (!changed || busy) return;
			await run(t("Saving"), () => source.setProjectCommands(device, project, list), {
				done: t("Saved"),
				failed: t("Couldn't save it. Try again."),
			});
		},
	};
};
