// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the composer's `/` menu lists: the slash commands the agent's CLI
// offers, as `maxd` read them once the CLI started. Until an agent's own
// list comes, the menu borrows the last one another agent of the same CLI
// had in the same project, since a project's commands rarely change from
// one session to the next. A query ranks names it starts first, then names
// that hold it, then descriptions that do, and within each the CLI's own
// commands lead, then the project's, yours, plugins', skills' and MCP
// servers'. A command that runs one of MaxHQ's own controls is left out
// where that control isn't, such as effort for a model that takes none.

import type { AgentId, CommandRun, CommandSource, SlashCommand } from "../bindings";
import { t } from "../i18n";
import type { ViewState } from "../view/replica";

/** The order the menu groups commands in, by where they come from. */
export const SOURCE_ORDER: readonly CommandSource[] = [
	"built_in",
	"project",
	"user",
	"plugin",
	"skill",
	"mcp",
];

/** The commands a `/` menu picks from. */
export type CommandFeed = {
	/** The commands, or null while none are known for the agent. */
	readonly commands: readonly SlashCommand[] | null;
	/** True when they're another agent's, shown until this one's own come. */
	readonly borrowed: boolean;
};

export const NO_COMMANDS: CommandFeed = { commands: null, borrowed: false };

/**
 * The commands an agent's `/` menu lists: its own, or else its lead's, or
 * else the last list of another agent of the same CLI in the same project,
 * on the same account if one has it, the most recently busy first.
 */
export const agentCommands = (view: ViewState, id: AgentId | null): CommandFeed => {
	if (id === null) return NO_COMMANDS;
	const lists = view.tables.agent_commands;
	const own = lists.get(id);
	if (own) return { commands: own.commands, borrowed: false };
	const agent = view.tables.agent.get(id);
	if (!agent) return NO_COMMANDS;
	const lead = agent.parent === null ? undefined : lists.get(agent.parent);
	if (lead) return { commands: lead.commands, borrowed: true };
	const project = view.tables.workspace.get(agent.workspace)?.project ?? null;
	let best: { commands: readonly SlashCommand[]; same: boolean; at: number } | null = null;
	for (const other of view.tables.agent.values()) {
		if (other.id === id || other.vendor !== agent.vendor) continue;
		const list = lists.get(other.id);
		if (!list) continue;
		const where = view.tables.workspace.get(other.workspace)?.project ?? null;
		if (other.workspace !== agent.workspace && (project === null || where !== project))
			continue;
		const same = other.account === agent.account;
		const at = other.last_activity_at;
		if (!best || (same && !best.same) || (same === best.same && at > best.at))
			best = { commands: list.commands, same, at };
	}
	return best ? { commands: best.commands, borrowed: true } : NO_COMMANDS;
};

/** Which of MaxHQ's own controls the agent's composer has, for the commands that open them. */
export type CommandOffers = {
	readonly model: boolean;
	readonly effort: boolean;
	readonly permission: boolean;
	readonly newAgent: boolean;
};

/** Whether picking a command that runs `run` does anything here. */
export const offersRun = (run: CommandRun, offers: CommandOffers): boolean => {
	switch (run) {
		case "text":
			return true;
		case "model":
			return offers.model;
		case "effort":
			return offers.effort;
		case "permission":
			return offers.permission;
		case "new_agent":
			return offers.newAgent;
	}
};

/** How well `command` matches `query`, lower first, or null for no match. */
const tierOf = (command: SlashCommand, query: string): number | null => {
	if (query === "") return 1;
	const names = [command.name, ...(command.aliases ?? [])].map((name) => name.toLowerCase());
	if (names[0] === query) return 0;
	if (names.some((name) => name.startsWith(query))) return 1;
	if (names.some((name) => name.includes(query))) return 2;
	if (command.description.toLowerCase().includes(query)) return 3;
	return null;
};

/**
 * The `/` menu for `query`, what follows the slash: the commands that
 * match and that `offers` lets run, best match first, then by where they
 * come from, then in the CLI's order, once per name.
 */
export const commandMenu = (
	commands: readonly SlashCommand[],
	query: string,
	offers: CommandOffers
): SlashCommand[] => {
	const wanted = query.trim().toLowerCase();
	const seen = new Set<string>();
	return commands
		.flatMap((command, order) => {
			const tier = tierOf(command, wanted);
			if (tier === null || !offersRun(command.run, offers)) return [];
			return [{ command, tier, source: SOURCE_ORDER.indexOf(command.source), order }];
		})
		.sort((a, b) => a.tier - b.tier || a.source - b.source || a.order - b.order)
		.flatMap(({ command }) => {
			const name = command.name.toLowerCase();
			if (seen.has(name)) return [];
			seen.add(name);
			return [command];
		});
};

/**
 * What the box shows dimmed after a picked command, until you type: its
 * argument hint, while the text is just `/name ` for a command that has
 * one. Null otherwise.
 */
export const commandHint = (text: string, commands: readonly SlashCommand[]): string | null => {
	const typed = /^\s*\/(\S+) $/u.exec(text);
	if (!typed) return null;
	const name = typed[1]!.toLowerCase();
	const command = commands.find(
		(each) =>
			each.name.toLowerCase() === name ||
			(each.aliases ?? []).some((alias) => alias.toLowerCase() === name)
	);
	return command?.hint ?? null;
};

/** The tag a row shows for where a command comes from, or null for the CLI's own. */
export const sourceTag = (source: CommandSource): string | null => {
	switch (source) {
		case "built_in":
			return null;
		case "project":
			return t("Project");
		case "user":
			return t("User");
		case "plugin":
			return t("Plugin");
		case "skill":
			return t("Skill");
		case "mcp":
			return t("MCP");
	}
};
