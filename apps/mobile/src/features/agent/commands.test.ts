// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Terminal } from "@maxhq/shared/bindings";
import { commandEntities, DEV, TEST } from "@maxhq/shared/test/project-commands";
import { applySnapshot } from "@maxhq/shared/view/replica";

import { type CommandActs, commandsPage, hasCommands, runningNames } from "./commands";

const see = (terminals: Partial<Terminal>[] = [], commands = [DEV, TEST]) =>
	applySnapshot({
		seq: 1,
		entities: [
			...commandEntities(commands),
			...terminals.map((one) => ({ entity: "terminal", device: "mac", title: "", ...one })),
		],
	} as never);

const dev = (over: Partial<Terminal> = {}): Partial<Terminal> => ({
	id: "t1",
	agent: "main",
	kind: { type: "run", command: "pnpm dev", private: true },
	status: { state: "running" },
	...over,
});

const page = (view: ReturnType<typeof see>, agent = "main", lets = true) => {
	const picked: string[] = [];
	const act =
		(what: string): CommandActs["run"] =>
		({ name }) =>
			picked.push(`${what} ${name}`);
	const acts = { run: act("run"), stop: act("stop"), again: act("again") };
	return { page: commandsPage(view, view.tables.agent.get(agent)!, lets, acts), picked };
};

describe("the Commands page", () => {
	it("runs one, and says where its list is from", () => {
		const { page: shown, picked } = page(see());
		expect([shown.title, shown.subtitle]).toEqual(["Commands", "Example App · Mac"]);
		expect(shown.footer).toBeUndefined();
		expect(shown.sections.map((s) => s.choices.map((c) => [c.label, c.detail]))).toEqual([
			[
				["Dev", "pnpm dev"],
				["Test", "pnpm test"],
			],
		]);
		shown.sections[0]!.choices[1]!.pick!();
		expect(picked).toEqual(["run Test"]);
	});

	it("stops one that runs in the agent's folder, or starts it over", () => {
		const view = see([dev()]);
		expect(runningNames(view, "beside")).toBe("Dev");
		expect(runningNames(view, "tree")).toBe("");
		const { page: shown, picked } = page(view, "beside");
		expect(shown.sections.map((s) => [s.title, s.choices.map((c) => c.label)])).toEqual([
			[undefined, ["Test"]],
			["Dev is running", ["Stop", "Run again"]],
		]);
		for (const choice of shown.sections[1]!.choices) choice.pick!();
		expect(picked).toEqual(["stop Dev", "again Dev"]);
	});

	it("needs the switch, but for Stop", () => {
		const { page: shown } = page(see([dev()]), "main", false);
		expect(
			shown.sections.flatMap((s) => s.choices.map((c) => [c.label, c.disabled ?? false]))
		).toEqual([
			["Test", true],
			["Stop", false],
			["Run again", true],
		]);
		expect(shown.footer).toMatch(/Let this phone do everything/);
	});

	it("is there only for an agent that can run one of some", () => {
		expect(hasCommands(see(), "main")).toBe(true);
		expect(hasCommands(see(), "boxed")).toBe(false);
		expect(hasCommands(see(), "yours")).toBe(false);
		expect(hasCommands(see([], []), "main")).toBe(false);
	});
});
