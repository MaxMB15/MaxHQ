// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a move does with the work in the agent's folder, in the reader's
// language: what goes along and where it lands, what stays and why, and
// what to know before it goes. The card of a move an agent asks for and the
// Move dialog say it with the same words, from what both devices found.

import { formatBytes } from "../agent-view/format";
import type { MoveWork, WorkStays, WorkWarning } from "../bindings";
import { t } from "../i18n";
import { formatFileSize } from "../local-models/wording";

/** The most files a line names. */
const NAMED = 5;

/** What a move says about the work, a sentence each. */
export type WorkLines = {
	/** What goes and where, or why it stays, and what git ignores. */
	readonly lines: readonly string[];
	/** What to know first. You may pass all of them. */
	readonly warnings: readonly string[];
};

/** Whether the work goes along. */
export const workGoes = (work: MoveWork | null | undefined): boolean =>
	!!work?.lands && !work.stays;

/** A size of work, such as "1.4 MB" or "2 GB". */
const size = (bytes: number): string => (bytes >= 1e9 ? formatFileSize(bytes) : formatBytes(bytes));

/** The most work a device takes when it doesn't say, in MB, as one transfer does. */
const MOST_MB = 2000;

/** The most the device it goes to takes of it, such as "1 GB". */
export const workLimit = (work: MoveWork | null | undefined): string =>
	size((work?.limit_mb ?? MOST_MB) * 1e6);

const names = (all: readonly string[]): string => {
	const first = all.slice(0, NAMED).join(", ");
	return all.length <= NAMED
		? first
		: t("{{names}} and {{count}} more", { names: first, count: all.length - NAMED });
};

/** The names a warning has, with an ellipsis when it counts more. */
const some = (count: number, all: readonly string[]): string =>
	count > all.length ? `${all.join(", ")}, …` : all.join(", ");

/** What there is to take along, such as "3 unpushed commits and 5 changed files". */
const workText = ({ commits, files }: MoveWork): string => {
	const ofCommits = t("{{count}} unpushed commits", { count: commits });
	const ofFiles = t("{{count}} changed files", { count: files });
	if (commits === 0) return ofFiles;
	if (files === 0) return ofCommits;
	return t("{{commits}} and {{files}}", { commits: ofCommits, files: ofFiles });
};

/** Why the work stays, as a sentence. */
const staysLine = (why: WorkStays, from: string, to: string): string => {
	switch (why.why) {
		case "older_from":
			return t("maxd on {{device}} is older and can't send it. Update maxd there first.", {
				device: from,
			});
		case "older_to":
			return t("maxd on {{device}} is older and can't take it. Update maxd there first.", {
				device: to,
			});
		case "container":
			return t(
				"An older maxd can't take work into or out of a container. Update it there, or push the work first."
			);
		case "unreachable":
			return t("Its container doesn't answer. Start it first, or wait for it to come back.");
		case "no_repo":
			return t("Its folder isn't in a git repository.");
		case "no_commits":
			return t("Its repository has no commit yet.");
		case "unfinished":
			return t(
				"A merge, rebase or the like isn't finished there. Finish it or call it off first."
			);
		case "no_checkout":
			return t("The folder on {{device}} isn't a checkout of its repository.", {
				device: to,
			});
		case "no_shared":
			return t(
				"The repository in that folder on {{device}} shares no commit with this one.",
				{ device: to }
			);
		case "too_big":
			return t("It's more than the {{limit}} {{device}} takes.", {
				limit: size(why.limit_mb * 1e6),
				device: to,
			});
		case "no_room":
			return t(
				"It takes {{needs}} of disk there with the checkout, and {{device}} has room for {{free}}.",
				{ needs: size(why.needs), device: to, free: size(why.free) }
			);
		case "twin_names":
			return t("{{device}} can't tell {{first}} and {{second}} apart.", {
				device: to,
				first: why.first,
				second: why.second,
			});
		case "odd_name":
			return t("{{device}} can't have a file named {{path}}.", {
				device: to,
				path: why.path,
			});
		case "failed":
			// Git's own words, or a device's, which come in English.
			return /[.!?]$/.test(why.reason) ? why.reason : `${why.reason}.`;
		default:
			return t("It can't go along.");
	}
};

/** Why the work lands on a branch by another name. */
const renamedLine = (renamed: string, device: string): string => {
	switch (renamed) {
		case "checked_out":
			return t(
				"The branch is new, since the agent's branch is checked out on {{device}} already.",
				{
					device,
				}
			);
		case "own_commits":
			return t(
				"The branch is new, since the agent's branch has other commits on {{device}}.",
				{
					device,
				}
			);
		case "detached":
			return t("The branch is new, since the agent is on none now.");
		default:
			return t(
				"The branch is new, since {{device}} can't have one by the name of the agent's.",
				{
					device,
				}
			);
	}
};

/** What keeps files that may be anyone's from running by themselves. */
export const untilTrusted = (): string =>
	t(
		"Until you trust them there, the new agent starts without the hooks, MCP servers and settings in them."
	);

/** Whether the work comes out of a container into a folder on a device. */
export const leavesContainer = (work: MoveWork | null | undefined): boolean =>
	(work?.warnings ?? []).some((warning) => warning.about === "leaves_container");

const warningLine = (warning: WorkWarning, from: string): string => {
	switch (warning.about) {
		case "shared_folder":
			return t(
				"{{count}} other agents work in the same folder, so what they changed goes along too.",
				{ count: warning.agents }
			);
		case "inner_repos":
			return t(
				"{{count}} repositories inside it, such as submodules, are empty there, and the work in them stays on {{device}}: {{names}}",
				{
					count: warning.count,
					device: from,
					names: some(warning.count, warning.names ?? []),
				}
			);
		case "outside_links":
			return t(
				"{{count}} changed links lead out of the folder and may lead nowhere there: {{names}}",
				{ count: warning.count, names: some(warning.count, warning.names ?? []) }
			);
		case "overlooked":
			return t(
				"{{count}} changed files stay on {{device}}, since git was told to overlook them: {{names}}",
				{
					count: warning.count,
					device: from,
					names: some(warning.count, warning.names ?? []),
				}
			);
		case "no_new_files":
			return t(
				"Git was told not to look for new files in that repository, so any there are stay on {{device}}.",
				{ device: from }
			);
		case "leaves_container":
			return `${t(
				"An agent in a container made these files, and outside it nothing holds back what runs them."
			)} ${untilTrusted()}`;
	}
};

const going = (work: MoveWork, from: string, to: string): string[] => {
	const place = work.lands;
	if (!place) return [];
	return [
		t("Goes along: {{work}}, about {{size}}, straight from {{from}} to {{to}}.", {
			work: workText(work),
			size: size(work.bytes),
			from,
			to,
		}),
		[
			t("Lands in a worktree of its own on {{device}}: {{path}}, on branch {{branch}}.", {
				device: to,
				path: place.path,
				branch: place.branch,
			}),
			...(place.renamed ? [renamedLine(place.renamed, to)] : []),
		].join(" "),
		t("Nothing in its folder on {{device}} changes, and nothing is pushed.", { device: from }),
	];
};

/**
 * The lines about the work of an agent that goes from `from` to `to`.
 * `work` is null when everything in its folder is committed and pushed.
 * With `sent` the project's own code comes from that device too, with
 * commits that may not be pushed anywhere.
 */
export const workLines = (
	work: MoveWork | null | undefined,
	from: string,
	to: string,
	sent = false
): WorkLines => {
	const nothing = !work || (work.commits === 0 && work.files === 0);
	if (!work || (nothing && !work.stays)) {
		return {
			lines: [
				sent
					? t("Everything in its folder is committed, and comes with the project.")
					: t(
							"Everything in its folder is committed and pushed, so there's no work to take along."
						),
			],
			warnings: [],
		};
	}
	const goes = workGoes(work);
	const lines = goes
		? going(work, from, to)
		: [
				[
					nothing
						? t("The work in its folder stays on {{device}}.", { device: from })
						: t("Stays on {{device}}: {{work}}.", {
								device: from,
								work: workText(work),
							}),
					staysLine(work.stays ?? { why: "other" }, from, to),
				].join(" "),
			];
	if (goes && (work.env_files ?? []).length > 0) {
		lines.push(
			t(
				"Files git ignores that go along, as the project's setting says: {{names}}. They can hold keys.",
				{ names: names(work.env_files ?? []) }
			)
		);
	}
	if (work.ignored > 0) {
		lines.push(
			t("{{count}} files and folders that git ignores stay on {{device}}: {{names}}", {
				count: work.ignored,
				device: from,
				names: some(work.ignored, work.ignored_names ?? []),
			})
		);
	}
	if (goes && (work.env_there ?? []).length > 0) {
		lines.push(
			t(
				"The project's own ignored files on {{device}} aren't copied in beside it, since they can hold keys: {{names}}",
				{ device: to, names: names(work.env_there ?? []) }
			)
		);
	}
	const warnings = goes
		? [
				...(work.warnings ?? []).map((warning) => warningLine(warning, from)),
				...(work.programs ?? []).map((programs) =>
					programs.there
						? t(
								"Git on {{device}} runs programs from the repository's own settings to write the files, outside any sandbox: {{settings}}. An agent can write those settings.",
								{ device: to, settings: programs.settings.join(", ") }
							)
						: t(
								"Git on {{device}} runs programs from the repository's own settings to read the files, outside any sandbox: {{settings}}. An agent can write those settings.",
								{ device: from, settings: programs.settings.join(", ") }
							)
				),
			]
		: [];
	return { lines, warnings };
};
