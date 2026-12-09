// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Entity, SlashCommand } from "../bindings";
import { agent, entities, NOW, project, workspace } from "../test/build";
import { applySnapshot } from "../view/replica";

import {
	agentCommands,
	type CommandOffers,
	commandHint,
	commandMenu,
	NO_COMMANDS,
	sourceTag,
} from "./commands";

const command = (name: string, over: Partial<SlashCommand> = {}): SlashCommand => ({
	name,
	description: "",
	source: "built_in",
	run: "text",
	...over,
});

const ALL: CommandOffers = { model: true, effort: true, permission: true, newAgent: true };
const NONE: CommandOffers = { model: false, effort: false, permission: false, newAgent: false };

const LIST: SlashCommand[] = [
	command("review-pr", { source: "project", description: "Review a pull request" }),
	command("compact", { description: "Clear the history but keep a summary", hint: "[focus]" }),
	command("mcp__docs__search", { source: "mcp", description: "Search the docs" }),
	command("context", { description: "Show what fills the context" }),
	command("model", { run: "model", description: "Set the model" }),
	command("effort", { run: "effort", description: "Set the effort level" }),
	command("clear", { run: "new_agent", aliases: ["reset", "new"], description: "Start over" }),
	command("planner", { source: "skill", description: "Plan before you build" }),
	command("release-notes", { source: "user", description: "Write the release notes" }),
];

const names = (list: readonly SlashCommand[]) => list.map((each) => each.name);

describe("commandMenu", () => {
	it("lists every command it can run, the CLI's own first, then by where they come from", () => {
		expect(names(commandMenu(LIST, "", ALL))).toEqual([
			"compact",
			"context",
			"model",
			"effort",
			"clear",
			"review-pr",
			"release-notes",
			"planner",
			"mcp__docs__search",
		]);
	});

	it("leaves out commands whose control this box hasn't", () => {
		expect(names(commandMenu(LIST, "", NONE))).toEqual([
			"compact",
			"context",
			"review-pr",
			"release-notes",
			"planner",
			"mcp__docs__search",
		]);
	});

	it("ranks a name it starts first, then a name that holds it, then a description", () => {
		// `clear` by its alias `reset`, and `planner` by "before".
		expect(names(commandMenu(LIST, "re", ALL))).toEqual([
			"clear",
			"review-pr",
			"release-notes",
			"planner",
		]);
		expect(names(commandMenu(LIST, "ear", ALL))).toEqual([
			"clear",
			"mcp__docs__search",
			"compact",
		]);
		expect(names(commandMenu(LIST, "summary", ALL))).toEqual(["compact"]);
	});

	it("puts the exact name first and matches aliases and any case", () => {
		expect(names(commandMenu(LIST, "Context", ALL))[0]).toBe("context");
		expect(names(commandMenu(LIST, "new", ALL))).toEqual(["clear"]);
		expect(commandMenu(LIST, "zzz", ALL)).toEqual([]);
	});

	it("lists a name once, the better match kept", () => {
		const twice = [
			command("deploy", { source: "user", description: "Yours" }),
			command("deploy", { source: "project", description: "The project's" }),
		];
		const menu = commandMenu(twice, "dep", ALL);
		expect(menu).toHaveLength(1);
		expect(menu[0]!.description).toBe("The project's");
	});
});

describe("commandHint", () => {
	it("shows a picked command's hint until you type after it", () => {
		expect(commandHint("/compact ", LIST)).toBe("[focus]");
		expect(commandHint("  /compact ", LIST)).toBe("[focus]");
		expect(commandHint("/compact n", LIST)).toBeNull();
		expect(commandHint("/compact", LIST)).toBeNull();
		expect(commandHint("/context ", LIST)).toBeNull();
		expect(commandHint("/unknown ", LIST)).toBeNull();
	});

	it("knows a command by its alias", () => {
		const list = [command("usage", { aliases: ["cost"], hint: "[period]" })];
		expect(commandHint("/cost ", list)).toBe("[period]");
	});
});

describe("sourceTag", () => {
	it("tags everything but the CLI's own", () => {
		expect(sourceTag("built_in")).toBeNull();
		expect(sourceTag("project")).toBe("Project");
		expect(sourceTag("mcp")).toBe("MCP");
	});
});

describe("agentCommands", () => {
	const lists = (...pairs: [string, SlashCommand[]][]): Entity[] =>
		pairs.map(([id, commands]) => ({ entity: "agent_commands", agent: id, commands }));
	const view = (parts: Entity[]) => applySnapshot({ seq: 1, entities: parts });
	const base = entities({
		projects: [project("p1", "Site")],
		workspaces: [
			workspace({ id: "w1", project: "p1" }),
			workspace({ id: "w2", project: "p1" }),
			workspace({ id: "w3" }),
		],
		agents: [
			agent({ id: "a1" }),
			agent({ id: "a2", workspace: "w2", last_activity_at: NOW - 5 }),
			agent({ id: "a3", workspace: "w2", last_activity_at: NOW - 1 }),
			agent({ id: "a4", workspace: "w3" }),
			agent({ id: "a5", vendor: "codex" }),
			agent({ id: "a6", parent: "a4" }),
			agent({ id: "a7", account: "acc-1", workspace: "w2", last_activity_at: NOW - 9 }),
		],
	});
	const own = [command("own")];
	const older = [command("older")];
	const newer = [command("newer")];
	const other = [command("other")];

	it("gives an agent its own list", () => {
		const state = view([...base, ...lists(["a1", own], ["a3", newer])]);
		expect(agentCommands(state, "a1")).toEqual({ commands: own, borrowed: false });
	});

	it("borrows a sub-agent's lead's list", () => {
		const state = view([...base, ...lists(["a4", other])]);
		expect(agentCommands(state, "a6")).toEqual({ commands: other, borrowed: true });
	});

	it("borrows the latest list of the same CLI in the same project", () => {
		const state = view([...base, ...lists(["a2", older], ["a3", newer], ["a4", other])]);
		expect(agentCommands(state, "a1")).toEqual({ commands: newer, borrowed: true });
	});

	it("prefers an agent on the same account", () => {
		const signedIn = view([
			...base.map((entity) =>
				entity.entity === "agent" && entity.id === "a1"
					? { ...entity, account: "acc-1" }
					: entity
			),
			...lists(["a3", newer], ["a7", older]),
		]);
		expect(agentCommands(signedIn, "a1")).toEqual({ commands: older, borrowed: true });
	});

	it("has none for another CLI, another project or no agent", () => {
		const state = view([...base, ...lists(["a4", other], ["a1", own])]);
		expect(agentCommands(state, "a5")).toEqual(NO_COMMANDS);
		expect(agentCommands(view([...base, ...lists(["a4", other])]), "a1")).toEqual(NO_COMMANDS);
		expect(agentCommands(state, null)).toEqual(NO_COMMANDS);
	});
});
