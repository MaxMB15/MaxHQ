// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The files a device saves before and after each turn of its agents, so
// taking a conversation back can take its files back too. A device's
// settings say whether, how large a checkout, and how long and how much it
// keeps, and a project's lift the size for that project. The copies never
// leave the device: all an app learns is what they take. A `maxd` from
// before this saves none.

import { formatBytes } from "../agent-view/format";
import {
	type DeviceId,
	type ProjectId,
	SAVED_FILES_DEFAULTS,
	SAVED_FILES_SINCE,
	type SavedFilesSettings,
	type SavedSpace,
} from "../bindings";
import { formatNumber, t } from "../i18n";
import { wordingFor } from "../lib/os";
import type { Option } from "../new-agent/spec";
import { plural } from "../status/format";
import { all, type ViewState } from "../view/replica";
import { linkForDevice } from "../view/select";

import { historyText } from "./memory";

/** A device's settings for saved files, with none left out. */
export type SavedFiles = Required<SavedFilesSettings>;

/** The settings with the defaults filled in. */
export const filledSavedFiles = (kept: SavedFilesSettings | undefined): SavedFiles => ({
	...SAVED_FILES_DEFAULTS,
	...kept,
});

/** Whether a device's `maxd` saves files around turns. */
export const savesFiles = (view: ViewState, device: DeviceId): boolean => {
	const protocol = linkForDevice(view, device)?.protocol ?? null;
	return protocol !== null && protocol >= SAVED_FILES_SINCE;
};

/** A device's settings for saved files. */
export const savedFilesOf = (view: ViewState, device: DeviceId): SavedFiles =>
	filledSavedFiles(view.tables.device_settings.get(device)?.saved_files);

/** Whether two devices' settings say the same. */
export const sameSavedFiles = (a: SavedFilesSettings, b: SavedFilesSettings): boolean => {
	const [one, two] = [filledSavedFiles(a), filledSavedFiles(b)];
	return (
		one.on === two.on &&
		one.max_files === two.max_files &&
		one.keep_days === two.keep_days &&
		one.max_mib === two.max_mib
	);
};

/** The card's words, for the settings search and the guide as well. */
export const SAVED_FILES_WORDS = {
	get title() {
		return t("Files saved for rewinding");
	},
	get on() {
		return t("Save files around each turn");
	},
	get left() {
		return t("What isn't saved");
	},
	get leftSub() {
		return t(
			"Files git ignores, files that look like secrets, such as env files and keys, files over 32 MB, and the files of agents in containers."
		);
	},
	get space() {
		return t("Saved now");
	},
	get remove() {
		return t("Delete everything saved");
	},
	get large() {
		return t("Save this project whatever its size");
	},
};

/** What saving does, where the copies are and who sees them. The line that says they can't go back goes once they can. */
export const savedFilesHint = (name: string, os: string | null | undefined): string => {
	const what = t(
		"Before and after each turn, MaxHQ copies what changed in the agent's checkout, so its files can go back when you take a conversation back. The copies are in MaxHQ's own folder on {{name}} and never leave that device.",
		{ name }
	);
	const lines = [what, t("MaxHQ can't put them back yet.")];
	if (wordingFor(os) === undefined) lines.push(t("Time Machine leaves them out."));
	return lines.join(" ");
};

/** One limit, as a settings row. */
export type SavedFilesRow = {
	readonly key: "max_files" | "keep_days" | "max_mib";
	readonly label: string;
	readonly sub: string;
	readonly options: readonly Option[];
};

/** The choices for one limit, with one set elsewhere that isn't among them. */
const choices = (
	offered: readonly number[],
	current: number,
	words: (value: number) => string
): Option[] =>
	[...new Set([...offered, current])]
		.sort((a, b) => a - b)
		.map((value) => ({ value: String(value), label: words(value) }));

/** The rows for a device's limits: how large a checkout, how long and how much. */
export const savedFilesRows = (shown: SavedFiles): readonly SavedFilesRow[] => [
	{
		key: "max_files",
		label: t("Largest checkout"),
		sub: t(
			"One with more files isn't saved, unless its project's settings say so. The first save of a large one can take minutes."
		),
		options: choices([10_000, 25_000, 50_000, 100_000, 250_000], shown.max_files, (files) =>
			plural(files, "file")
		),
	},
	{
		key: "keep_days",
		label: t("Keep them for"),
		sub: t("A turn's files go after this, and when you delete its agent."),
		options: choices([7, 14, 30, 60, 90, 180, 365], shown.keep_days, (days) =>
			plural(days, "day")
		),
	},
	{
		key: "max_mib",
		label: t("Use at most"),
		sub: t("For all agents on the device together. Past it the oldest go first."),
		options: choices([512, 1024, 2048, 5120, 10_240, 20_480], shown.max_mib, historyText),
	},
];

/** What the saved files take, in words. */
export const savedSpaceText = ({ bytes, agents }: SavedSpace): string => {
	if (bytes === 0) return t("Nothing is saved.");
	const size =
		bytes < 1_000_000_000
			? formatBytes(bytes)
			: t("{{value1}} GB", {
					value1: formatNumber(bytes / 1_000_000_000, { maximumFractionDigits: 1 }),
				});
	// A first save that's under way has no agent yet.
	return agents === 0
		? size
		: t("{{size}} for {{agents}}", { size, agents: plural(agents, "agent") });
};

/** The question asked before everything saved on the device named `name` goes. */
export const deleteSavedQuestion = (name: string) => ({
	title: t("Delete the files saved on {{name}}?", { name }),
	detail: t(
		"The files from before those turns can't be put back after this. Your own files and your agents aren't touched. The next turns are saved again, unless you turn that off."
	),
	action: t("Delete"),
});

/** Whether a project's files are saved on a device whatever its size. */
export const savesLarge = (view: ViewState, project: ProjectId, device: DeviceId): boolean =>
	all(view, "project_settings").find((one) => one.project === project && one.device === device)
		?.save_large ?? false;

/** What the project's switch does on the device named `name`. */
export const saveLargeHint = (view: ViewState, device: DeviceId, name: string): string => {
	const { on, max_files } = savedFilesOf(view, device);
	return on
		? t(
				"{{name}} saves the files around an agent's turns for checkouts with up to {{files}}. Turn this on for a project with more. Its first save can take minutes.",
				{ name, files: plural(max_files, "file") }
			)
		: t(
				"{{name}} saves no files around turns. Turn on Save files around each turn in its settings first.",
				{ name }
			);
};
