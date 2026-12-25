// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import type { AgentId, NoteId, ProjectId, SlashCommand } from "../bindings";
import type { AgentRef, GitItemRef } from "../pills/draft";
import type { SkillFeed } from "../skills/feed";
import { agent } from "../test/build";
import type { NoteChoice } from "../view/notes";
import type { ProjectChoice } from "../view/project-choices";

import {
	FINDS_EVERYTHING,
	groupAside,
	groupName,
	menuContents,
	type MenuFound,
	type MenuInputs,
	menuGroups,
	menuLabel,
	menuLooks,
	type MenuOption,
	menuPick,
	menuStatus,
	menuWord,
	optionText,
} from "./menu";

const SKILLS: SkillFeed = { cli: "claude", skills: [], loading: false, notice: null };

const inputs = (over: Partial<MenuInputs> = {}): MenuInputs => ({
	agent: "a1" as AgentId,
	agents: [agent({ id: "a1", title: "Self" }), agent({ id: "a2", title: "Usage meter" })],
	trigger: { kind: "path", query: "" },
	keep: null,
	skills: SKILLS,
	...over,
});

const item: GitItemRef = {
	type: "git_item",
	repo: "owner/repo",
	number: 412,
	kind: "pull_request",
	state: "open",
	title: "Fix the cache",
	url: "https://example.com/pull/412",
} as GitItemRef;

const note: NoteChoice = {
	ref: {
		type: "note",
		project: "p1" as ProjectId,
		note: "n1" as NoteId,
		title: "Release steps",
		copy: null,
	} as NoteChoice["ref"],
	shown: "Release steps",
	projectName: "Other",
	own: false,
};

describe("projects in the @ menu", () => {
	const projects: ProjectChoice[] = [
		{ project: "p1", mention: "Comet", handle: "Comet", agent: "a9" },
		{ project: "p2", mention: "Quiet", handle: "Quiet", agent: null },
	];
	const at = (query: string) =>
		inputs({ agent: null, projects, trigger: { kind: "path", query } });

	it("names each by its name, and says where its files are", () => {
		const { options } = menuContents(at("com"), null);
		expect(options).toEqual([{ kind: "project", project: projects[0] }]);
		expect(optionText(options[0]!)).toEqual({ label: "Comet", detail: "Comet/ for its files" });
		expect(menuPick(options[0]!, { onPath: null, agentPill: () => null })).toMatchObject({
			segments: [{ type: "text", text: "Comet" }],
			spaced: true,
		});
	});

	it("finds a project's files through its agent once you type a slash", () => {
		expect(menuLooks(at("comet"))).toBe(false);
		expect(menuLooks(at("quiet/src"))).toBe(false);
		expect(menuLooks(at("comet/ma"))).toBe(true);
		const paths = [{ path: "src/main.rs", kind: "file" as const }];
		const found = { kind: "path" as const, query: "ma", paths };
		const elsewhere = menuContents(at("comet/ma"), { ...found, in: "other" });
		expect(elsewhere).toMatchObject({ options: [], loading: true });
		const { options, loading } = menuContents(at("comet/ma"), { ...found, in: "a9" });
		expect(loading).toBe(false);
		expect(options).toEqual([
			{
				kind: "path",
				path: "Comet/src/main.rs",
				folder: false,
				from: { agent: "a9", path: "src/main.rs" },
			},
		]);
		const onPath = vi.fn(() => []);
		menuPick(options[0]!, { onPath, agentPill: () => null });
		expect(onPath).toHaveBeenCalledWith("Comet/src/main.rs", {
			agent: "a9",
			path: "src/main.rs",
		});
	});
});

describe("menuLooks", () => {
	it("looks up files only for a field that takes them, and nothing without an agent", () => {
		expect(menuLooks(inputs())).toBe(true);
		expect(menuLooks(inputs({ files: false }))).toBe(false);
		expect(menuLooks(inputs({ agent: null }))).toBe(false);
		expect(menuLooks(inputs({ trigger: { kind: "git-item", query: "4" } }))).toBe(true);
	});
});

describe("menuContents", () => {
	it("offers found paths, other agents and notes for @", () => {
		const contents = menuContents(inputs({ notes: [note] }), {
			kind: "path",
			query: "",
			paths: [{ path: "src/main.rs", kind: "file" }] as never,
		});
		expect(contents.options.map((option) => option.kind)).toEqual(["path", "agent", "note"]);
		expect(contents.loading).toBe(false);
	});

	it("waits for the answer to each word, and narrows the one before meanwhile", () => {
		expect(menuContents(inputs(), null).loading).toBe(true);
		const found: MenuFound = {
			kind: "path",
			query: "main",
			paths: [{ path: "src/main.rs", kind: "file" }],
		};
		const at = (query: string, last: MenuFound = found) =>
			menuContents(inputs({ agents: [], trigger: { kind: "path", query } }), last);
		expect(at("main")).toMatchObject({ loading: false, options: [{ path: "src/main.rs" }] });
		expect(at("mainr")).toMatchObject({ loading: true, options: [{ path: "src/main.rs" }] });
		expect(menuStatus("path", at("cache"))).toBe("Searching");
		expect(menuStatus("path", at("cache", { ...found, query: "cache", paths: [] }))).toMatch(
			/^No files.* match$/
		);
		// So does one that failed for another word.
		const failed: MenuFound = { kind: "failed", query: "main", for: "path" };
		expect(at("main", failed)).toMatchObject({ loading: false });
		expect(menuStatus("path", at("cache", failed))).toBe("Searching");
	});

	it("says when the folder couldn't be searched", () => {
		const contents = menuContents(inputs(), { kind: "failed", query: "", for: "path" });
		expect(contents.notice).toBe("Couldn't search this agent's folder");
	});

	it("offers the found pull requests and Keep as text for #", () => {
		const contents = menuContents(
			inputs({ trigger: { kind: "git-item", query: "412" }, keep: 412 }),
			{
				kind: "git-item",
				query: "412",
				search: { repo: "owner/repo", items: [item], unavailable: null },
			}
		);
		expect(contents.options).toEqual([
			{ kind: "git", item },
			{ kind: "keep", number: 412 },
		]);
	});

	it("offers the agent's commands for /, without those whose control the box hasn't", () => {
		const commands: SlashCommand[] = [
			{ name: "compact", description: "Compact", source: "built_in", run: "text" },
			{ name: "model", description: "Set the model", source: "built_in", run: "model" },
		];
		const contents = menuContents(
			inputs({
				trigger: { kind: "command", query: "" },
				commands: { commands, borrowed: false },
				offers: { model: false, effort: false, permission: false, newAgent: false },
			}),
			null
		);
		expect(contents).toEqual({
			options: [{ kind: "command", command: commands[0] }],
			loading: false,
			notice: null,
			borrowed: false,
		});
		expect(groupAside("command", contents)).toBe("1 command");
		expect(groupAside("command", { ...contents, borrowed: true })).toBe(
			"From an earlier session · 1 command"
		);
		expect(groupAside("skill", contents)).toBeNull();
		expect(menuLooks(inputs({ trigger: { kind: "command", query: "" } }))).toBe(false);
	});

	it("says commands come once the agent has started", () => {
		const contents = menuContents(inputs({ trigger: { kind: "command", query: "" } }), null);
		expect(contents.options).toEqual([]);
		expect(contents.notice).toBe("Commands show once the agent has started");
	});

	it("offers nothing with no menu open", () => {
		expect(menuContents(inputs({ trigger: null }), null).options).toEqual([]);
	});
});

describe("menuPick", () => {
	const pill: AgentRef = {
		type: "agent",
		agent: "a2" as AgentId,
		title: "Usage meter",
		vendor: "claude",
		device: "d1",
		excerpt: null,
	} as AgentRef;
	const ways = { onPath: () => [], agentPill: () => pill };

	it("puts an agent's pill in", () => {
		const option: MenuOption = { kind: "agent", agent: agent({ id: "a2" }) };
		expect(menuPick(option, ways).segments).toEqual([{ type: "pill", pill }]);
	});

	it("puts a number in as text, spaced, and seeds its pill", () => {
		const chosen = menuPick({ kind: "git", item }, ways);
		expect(chosen).toMatchObject({
			segments: [{ type: "text", text: "#412" }],
			spaced: true,
			seed: item,
		});
	});

	it("asks the box for a picked folder's segments, with its slash", () => {
		const asked: string[] = [];
		const onPath = (path: string) => {
			asked.push(path);
			return [{ type: "text" as const, text: path }];
		};
		menuPick({ kind: "path", path: "src", folder: true }, { ...ways, onPath });
		expect(asked).toEqual(["src/"]);
	});

	it("puts nothing in for a field that takes no files", () => {
		const chosen = menuPick(
			{ kind: "path", path: "a", folder: false },
			{ ...ways, onPath: null }
		);
		expect(chosen.segments).toBeNull();
	});

	it("puts a command in as text, spaced, or runs MaxHQ's control and takes the word out", () => {
		const text: SlashCommand = {
			name: "compact",
			description: "",
			source: "built_in",
			run: "text",
		};
		expect(menuPick({ kind: "command", command: text }, ways)).toEqual({
			segments: [{ type: "text", text: "/compact" }],
			spaced: true,
			seed: null,
			keep: null,
			run: null,
		});
		const model: SlashCommand = { ...text, name: "model", run: "model" };
		expect(menuPick({ kind: "command", command: model }, ways)).toMatchObject({
			segments: [],
			run: "model",
		});
	});

	it("keeps a number as text", () => {
		expect(menuPick({ kind: "keep", number: 7 }, ways)).toMatchObject({
			segments: null,
			keep: 7,
		});
	});
});

describe("menu words", () => {
	it("names the word at the caret so a closed menu stays shut", () => {
		expect(menuWord("see @src", 8)).toBe("4:@src");
		expect(menuWord("see src", 7)).toBeNull();
		expect(menuWord("see @src", null)).toBeNull();
	});

	it("labels options and groups them by kind", () => {
		const options: MenuOption[] = [
			{ kind: "path", path: "src", folder: true },
			{ kind: "path", path: "a.ts", folder: false },
			{ kind: "note", note },
		];
		expect(optionText(options[0]!)).toEqual({ label: "src/" });
		expect(optionText({ kind: "note", note })).toEqual({
			label: "Release steps",
			detail: "Other",
		});
		expect(menuGroups(options).map((group) => [group.kind, group.start])).toEqual([
			["path", 0],
			["note", 2],
		]);
		expect(groupName("git")).toBe("Pull requests and issues");
	});

	it("says what an empty menu found", () => {
		const empty = { options: [], loading: false, notice: null };
		expect(menuStatus("path", empty, { files: false, notes: false })).toBe("No agents match");
		expect(menuStatus("skill", { ...empty, loading: true })).toBe("Searching");
		expect(menuLabel("path", FINDS_EVERYTHING)).toBe("Files, folders, agents and notes");
		expect(menuStatus("command", empty)).toBe("No commands match");
		expect(menuLabel("command", FINDS_EVERYTHING)).toBe("Commands");
		expect(groupName("command")).toBe("Commands");
	});
});
