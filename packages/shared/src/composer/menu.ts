// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the `@`, `#` and `$` menus offer, and what a pick puts in the box.
// `@` finds files and folders in the agent's workspace, other agents in a
// group of their own, and notes in another, the agent's own project's
// first. A field that takes no files leaves them out, and one with no
// agent of its own finds no pull requests either. The dispatcher's names
// projects too, and finds a project's files once you type `/` after its
// name, as an agent of the project sees them. `#` finds pull requests
// and issues in the agent's repository, and with the caret in a shown
// `#123` it offers Keep as text too. `$` lists the skills the agent's CLI
// offers there, from the last scan, and `/` at the start the slash commands
// it offers, as commands.ts ranks them. A lookup waits for a short pause in
// typing, an answer for a word that has changed since is dropped, and the
// last answer narrows while the next is on its way. Each app draws the
// menu its own way.

import { useEffect, useMemo, useRef, useState } from "react";

import type { Agent, AgentId, CommandRun, EffectiveSkill, SlashCommand } from "../bindings";
import type { DataSource, GitItemSearch, PathMatch } from "../data/source";
import { formatList, t } from "../i18n";
import type { AgentRef, GitItemRef, Segment } from "../pills/draft";
import { rankGitItems } from "../pills/git-matches";
import { detectTrigger, type Trigger } from "../pills/trigger";
import type { SkillFeed } from "../skills/feed";
import { skillHint, skillLabel, skillMenu } from "../skills/menu";
import { sentence } from "../status/format";
import { type ProjectChoice, projectPath, projectsNamed } from "../view/project-choices";
import { type CommandFeed, type CommandOffers, commandMenu, NO_COMMANDS } from "./commands";
import type { NoteChoice } from "../view/notes";

/** How long typing pauses before a menu looks its word up. */
export const MENU_DELAY_MS = 180;

const MAX_AGENTS = 5;

const MAX_PROJECTS = 5;

const MAX_NOTES = 6;

const MAX_GIT_ITEMS = 8;

/** One thing a menu offers. */
export type MenuOption =
	| {
			readonly kind: "path";
			readonly path: string;
			readonly folder: boolean;
			/** Where it is, when that's not the box's own agent's folder. */
			readonly from?: FoundPath;
	  }
	| { readonly kind: "project"; readonly project: ProjectChoice }
	| { readonly kind: "agent"; readonly agent: Agent }
	| { readonly kind: "note"; readonly note: NoteChoice }
	| { readonly kind: "git"; readonly item: GitItemRef }
	| { readonly kind: "keep"; readonly number: number }
	| { readonly kind: "skill"; readonly skill: EffectiveSkill }
	| { readonly kind: "command"; readonly command: SlashCommand };

/** A file or folder in an agent's folder, by its path there. */
export type FoundPath = { readonly agent: AgentId; readonly path: string };

/** The menus that look their word up on the device. */
type LookupKind = Exclude<Trigger["kind"], "skill" | "command">;

/** What the last lookup found, for which kind of menu and which word. */
export type MenuFound = { readonly query: string } &
	/** The paths found, and the agent whose folder they're in. */
	(
		| { readonly kind: "path"; readonly paths: readonly PathMatch[]; readonly in?: AgentId }
		| { readonly kind: "git-item"; readonly search: GitItemSearch }
		| { readonly kind: "failed"; readonly for: LookupKind }
	);

/** A menu's options and what it says while it has none. */
export type MenuContents = {
	readonly options: readonly MenuOption[];
	/** True until the answer for this word comes back. The one before narrows meanwhile. */
	readonly loading: boolean;
	/** Why there's nothing to find, such as an agent with no GitHub repository. */
	readonly notice: string | null;
	/** True when the `/` menu shows another agent's commands until this one's own come. */
	readonly borrowed?: boolean;
};

/** Whether each character of the query shows up in the text, in order. */
const fuzzy = (text: string, query: string): boolean => {
	let at = 0;
	for (const char of text.toLowerCase()) if (char === query[at]) at += 1;
	return at === query.length;
};

/** What a menu works from, besides the lookup's answer. */
export type MenuInputs = {
	/** The agent whose folder and repo the lookups search, and whom `@` leaves out, or null. */
	readonly agent: AgentId | null;
	/** The agents the `@` menu can name. */
	readonly agents: readonly Agent[];
	/** The notes that match the `@` menu's word. */
	readonly notes?: readonly NoteChoice[];
	/** Whether `@` finds files and folders. */
	readonly files?: boolean;
	/** The projects `@` names, and with `files` finds files in. */
	readonly projects?: readonly ProjectChoice[];
	/** The word the menu is for, or null while none is open. */
	readonly trigger: Pick<Trigger, "kind" | "query"> | null;
	/** The shown number the caret is in, if it's in one. */
	readonly keep: number | null;
	/** What the `$` menu lists from. */
	readonly skills: SkillFeed;
	/** What the `/` menu lists from, and which of MaxHQ's controls its commands can open. */
	readonly commands?: CommandFeed;
	readonly offers?: CommandOffers;
};

/** A box with no MaxHQ controls, whose `/` menu lists only commands sent as text. */
const NO_CONTROLS: CommandOffers = {
	model: false,
	effort: false,
	permission: false,
	newAgent: false,
};

/**
 * Where the open menu looks its word up: the agent whose folder or repo it
 * searches, what for, and the project's name that starts each path when it
 * isn't the box's own agent's folder. Null when it looks nothing up.
 */
const lookupOf = ({
	agent,
	files = true,
	projects = [],
	trigger,
}: MenuInputs): {
	readonly agent: AgentId;
	readonly query: string;
	readonly under: string | null;
} | null => {
	if (trigger?.kind === "git-item")
		return agent === null ? null : { agent, query: trigger.query, under: null };
	if (trigger?.kind !== "path" || !files) return null;
	if (agent !== null) return { agent, query: trigger.query, under: null };
	const inside = projectPath(projects, trigger.query);
	return inside && { agent: inside.agent, query: inside.path, under: inside.handle };
};

/** Whether the open menu looks its word up on the agent's device. */
export const menuLooks = (inputs: MenuInputs): boolean => lookupOf(inputs) !== null;

/** What the open menu offers, from the last lookup's answer. */
export const menuContents = (inputs: MenuInputs, found: MenuFound | null): MenuContents => {
	const { agent, agents, notes = [], projects = [], trigger, keep, skills } = inputs;
	const { commands = NO_COMMANDS, offers = NO_CONTROLS } = inputs;
	const kind = trigger?.kind ?? null;
	const query = trigger?.query ?? "";
	const lookup = lookupOf(inputs);
	const looks = lookup !== null;
	if (kind === null) return { options: [], loading: false, notice: null };
	if (kind === "skill") {
		return {
			options: skillMenu(skills.skills ?? [], skills.cli, query).map((skill): MenuOption => ({
				kind: "skill",
				skill,
			})),
			loading: skills.loading,
			notice: skills.notice,
		};
	}
	if (kind === "command") {
		const list = commands.commands;
		return {
			options: (list ? commandMenu(list, query, offers) : []).map((command): MenuOption => ({
				kind: "command",
				command,
			})),
			loading: false,
			notice: list === null ? t("Commands show once the agent has started") : null,
			borrowed: commands.borrowed,
		};
	}
	// A project's files are looked up by what follows its name, in the folder of an agent of it.
	const answered =
		lookup !== null &&
		found?.query === lookup.query &&
		(found.kind !== "path" || lookup.under === null || found.in === lookup.agent);
	const failed = answered && found.kind === "failed" && found.for === kind;
	const loading = looks && !failed && !(answered && found.kind === kind);
	if (kind === "path") {
		const wanted = query.toLowerCase();
		const under = lookup?.under ?? null;
		const paths =
			lookup && found?.kind === "path" && (under === null || found.in === lookup.agent)
				? found.paths
				: [];
		const sought = lookup?.query.toLowerCase() ?? "";
		const options: MenuOption[] = [
			...paths
				.filter((match) => fuzzy(match.path, sought))
				.map((match): MenuOption => ({
					kind: "path",
					path: under === null ? match.path : `${under}/${match.path}`,
					folder: match.kind === "folder",
					...(lookup && under !== null
						? { from: { agent: lookup.agent, path: match.path } }
						: {}),
				})),
			...projectsNamed(projects, wanted)
				.slice(0, MAX_PROJECTS)
				.map((project): MenuOption => ({ kind: "project", project })),
			...agents
				.filter((each) => each.id !== agent && each.title.toLowerCase().includes(wanted))
				.slice(0, MAX_AGENTS)
				.map((each): MenuOption => ({ kind: "agent", agent: each })),
			...notes.slice(0, MAX_NOTES).map((note): MenuOption => ({ kind: "note", note })),
		];
		return {
			options,
			loading,
			notice: failed ? t("Couldn't search this agent's folder") : null,
		};
	}
	const search = looks && found?.kind === "git-item" ? found.search : null;
	const items = search ? rankGitItems({ items: search.items, query, limit: MAX_GIT_ITEMS }) : [];
	return {
		options: [
			...items.map((item): MenuOption => ({ kind: "git", item })),
			...(keep === null ? [] : [{ kind: "keep", number: keep } as const]),
		],
		loading,
		notice: failed ? t("Couldn't reach GitHub") : (search?.unavailable ?? null),
	};
};

/** What the open menu offers, looking its word up after a pause in typing. */
export const useMenuContents = (inputs: MenuInputs & { source: DataSource }): MenuContents => {
	const { source, agent, agents, notes, files, projects, trigger, keep, skills } = inputs;
	const { commands, offers } = inputs;
	const [found, setFound] = useState<MenuFound | null>(null);
	const asked = useRef(0);
	const kind = trigger?.kind ?? null;
	const query = trigger?.query ?? "";
	const lookup = lookupOf(inputs);
	const where = lookup?.agent ?? null;
	const sought = lookup?.query ?? "";

	useEffect(() => {
		if (where === null || (kind !== "path" && kind !== "git-item")) return;
		const ask = ++asked.current;
		const timer = setTimeout(() => {
			const answer: Promise<MenuFound> =
				kind === "path"
					? source
							.findPaths(where, sought)
							.then((paths) => ({ kind, query: sought, paths, in: where }))
					: source
							.findGitItems(where, sought)
							.then((search) => ({ kind, query: sought, search }));
			answer.then(
				(next) => {
					if (asked.current === ask) setFound(next);
				},
				() => {
					if (asked.current === ask)
						setFound({ kind: "failed", query: sought, for: kind });
				}
			);
		}, MENU_DELAY_MS);
		return () => clearTimeout(timer);
	}, [kind, sought, source, where]);

	return useMemo(
		() =>
			menuContents(
				{
					agent,
					agents,
					notes,
					files,
					projects,
					trigger: kind && { kind, query },
					keep,
					skills,
					commands,
					offers,
				},
				found
			),
		[agent, agents, commands, files, found, keep, kind, notes, offers, projects, query, skills]
	);
};

/** Names the word at the caret that a menu is for, so closing it can keep it shut. */
export const menuWord = (text: string, caret: number | null): string | null => {
	const trigger = caret === null ? null : detectTrigger(text, caret);
	return trigger
		? `${trigger.rangeStart}:${text.slice(trigger.rangeStart, trigger.rangeEnd)}`
		: null;
};

/** What a pick does to the box. */
export type MenuPick = {
	/** What goes in place of the menu's word, or null when nothing does. */
	readonly segments: readonly Segment[] | null;
	/** Whether a space follows what goes in. */
	readonly spaced: boolean;
	/** A pull request or issue the box now knows, to show as a pill. */
	readonly seed: GitItemRef | null;
	/** A number to keep as text, which also shuts the menu. */
	readonly keep: number | null;
	/** One of MaxHQ's own controls to open, the command's word gone from the box. */
	readonly run: Exclude<CommandRun, "text"> | null;
};

const NOTHING: MenuPick = { segments: null, spaced: false, seed: null, keep: null, run: null };

/**
 * What a picked file or folder puts in: `path` as the menu showed it, and
 * where it is when that's not the box's own agent's folder.
 */
export type OnPath = (path: string, from?: FoundPath) => readonly Segment[];

/**
 * What picking `option` does. `onPath` makes a picked file or folder's
 * segments, or is null when the box takes none, and `agentPill` makes an
 * agent's pill, or null for none.
 */
export const menuPick = (
	option: MenuOption,
	{
		onPath,
		agentPill,
	}: {
		readonly onPath: OnPath | null;
		readonly agentPill: (agent: Agent) => AgentRef | null;
	}
): MenuPick => {
	switch (option.kind) {
		case "path": {
			const shut = (path: string) => `${path}${option.folder ? "/" : ""}`;
			const { from } = option;
			const segments =
				onPath?.(shut(option.path), from && { ...from, path: shut(from.path) }) ?? [];
			return segments.length > 0 ? { ...NOTHING, segments } : NOTHING;
		}
		case "project":
			// The dispatcher knows a project by its name, so it goes in as words.
			return {
				...NOTHING,
				segments: [{ type: "text", text: option.project.mention }],
				spaced: true,
			};
		case "agent": {
			const pill = agentPill(option.agent);
			return pill ? { ...NOTHING, segments: [{ type: "pill", pill }] } : NOTHING;
		}
		case "note":
			return { ...NOTHING, segments: [{ type: "pill", pill: option.note.ref }] };
		case "git":
			return {
				...NOTHING,
				segments: [{ type: "text", text: `#${option.item.number}` }],
				spaced: true,
				seed: option.item,
			};
		case "keep":
			return { ...NOTHING, keep: option.number };
		case "skill":
			// The skill goes in as `$name`.
			return {
				...NOTHING,
				segments: [{ type: "text", text: `$${option.skill.name}` }],
				spaced: true,
			};
		case "command": {
			const { name, run } = option.command;
			// A command sent as text goes in as `/name ` for what follows it,
			// and one MaxHQ runs takes its word out and opens its control.
			return run === "text"
				? { ...NOTHING, segments: [{ type: "text", text: `/${name}` }], spaced: true }
				: { ...NOTHING, segments: [], run };
		}
	}
};

/** An option's words: its label, and a detail to show after it. */
export const optionText = (option: MenuOption): { label: string; detail?: string } => {
	switch (option.kind) {
		case "path":
			return { label: option.folder ? `${option.path}/` : option.path };
		case "project":
			return {
				label: option.project.mention,
				...(option.project.agent === null
					? {}
					: { detail: t("{{name}}/ for its files", { name: option.project.handle }) }),
			};
		case "agent":
			return { label: option.agent.title };
		case "note":
			return {
				label: option.note.shown,
				...(option.note.own ? {} : { detail: option.note.projectName }),
			};
		case "git":
			return { label: option.item.title, detail: `#${option.item.number}` };
		case "keep":
			return { label: t("Keep #{{number}} as text", { number: String(option.number) }) };
		case "skill":
			return { label: skillLabel(option.skill), detail: skillHint(option.skill) };
		case "command":
			return { label: `/${option.command.name}`, detail: option.command.description };
	}
};

/** The heading over each kind of option. */
export const groupName = (kind: MenuOption["kind"]): string =>
	({
		path: () => t("Files and folders"),
		project: () => t("Projects"),
		agent: () => t("Agents"),
		note: () => t("Notes"),
		git: () => t("Pull requests and issues"),
		keep: () => t("This number"),
		skill: () => t("Skills"),
		command: () => t("Commands"),
	})[kind]();

/** A run of options of one kind, with the index its first has in the whole list. */
export type MenuGroup = {
	readonly kind: MenuOption["kind"];
	readonly start: number;
	readonly options: MenuOption[];
};

/** The options in runs of one kind, in their order. */
export const menuGroups = (options: readonly MenuOption[]): MenuGroup[] => {
	const groups: MenuGroup[] = [];
	options.forEach((option, index) => {
		const last = groups.at(-1);
		if (last?.kind === option.kind) last.options.push(option);
		else groups.push({ kind: option.kind, start: index, options: [option] });
	});
	return groups;
};

/** What a field's `@` menu finds, for the words that name it. */
export type MenuFinds = {
	readonly files: boolean;
	readonly notes: boolean;
	readonly projects?: boolean;
};

export const FINDS_EVERYTHING: MenuFinds = { files: true, notes: true };

/** What the `@` menu finds, such as "files, folders, agents and notes", or with "or". */
const pathFinds = (finds: MenuFinds, type: "conjunction" | "disjunction"): string =>
	formatList(
		[
			...(finds.projects ? [t("projects")] : []),
			...(finds.files ? [t("files"), t("folders")] : []),
			t("agents"),
			...(finds.notes ? [t("notes")] : []),
		],
		{ type }
	);

/** What an open menu with no options says, or null while it has some. */
export const menuStatus = (
	kind: Trigger["kind"],
	{ options, loading, notice }: MenuContents,
	finds: MenuFinds = FINDS_EVERYTHING
): string | null => {
	if (options.length > 0) return null;
	if (notice !== null) return notice;
	if (loading) return t("Searching");
	switch (kind) {
		case "path":
			return t("No {{pathFinds}} match", { pathFinds: pathFinds(finds, "disjunction") });
		case "git-item":
			return t("No pull requests or issues match");
		case "skill":
			return t("No skills match");
		case "command":
			return t("No commands match");
	}
};

/**
 * What a group's heading shows on its other side, or null for nothing: the
 * `/` menu counts its commands, and says when they're from an earlier
 * session because the agent hasn't listed its own yet.
 */
export const groupAside = (kind: MenuOption["kind"], contents: MenuContents): string | null => {
	if (kind !== "command") return null;
	const count = t("{{count, number}} commands", { count: contents.options.length });
	return contents.borrowed ? `${t("From an earlier session")} · ${count}` : count;
};

/** What a screen reader calls the open menu. */
export const menuLabel = (kind: Trigger["kind"], finds: MenuFinds = FINDS_EVERYTHING): string => {
	switch (kind) {
		case "path":
			return sentence(pathFinds(finds, "conjunction"));
		case "git-item":
			return t("Pull requests and issues");
		case "skill":
			return t("Skills");
		case "command":
			return t("Commands");
	}
};
