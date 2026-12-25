// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { FoundCommand } from "../bindings";
import { device, link } from "../test/build";
import { commandEntities, DEV, TEST } from "../test/project-commands";
import { applySnapshot } from "../view/replica";
import { commandsOf, type CommandRow, offersFor, sameCommands } from "./form";
import { commandsFor, commandsOn, keepsCommands } from "./saved";

const see = (entities = commandEntities()) => applySnapshot({ seq: 1, entities } as never);

const row = (over: Partial<CommandRow>): CommandRow => ({
	id: 1,
	name: "",
	command: "",
	keeps_running: false,
	key: null,
	...over,
});

describe("the commands a device keeps", () => {
	it("gives an agent the ones of its project on its device", () => {
		expect(commandsFor(see(), "tree")).toMatchObject({
			projectName: "Example App",
			commands: [DEV, TEST],
			keeps: true,
			takes: true,
			blocked: null,
		});
		expect(commandsFor(see(), "boxed")).toMatchObject({
			takes: false,
			blocked: "MaxHQ runs no commands in containers yet.",
		});
		expect(commandsFor(see(), "yours")?.takes).toBe(false);
		expect(commandsFor(see(), "gone")).toBeNull();
	});

	it("knows none on another device, whatever that one keeps", () => {
		expect(commandsOn(see(), "p1", "other")).toEqual([]);
	});

	it("knows an older maxd keeps none", () => {
		const view = see(commandEntities([], 131));
		expect(keepsCommands(view, "mac")).toBe(false);
		expect(commandsFor(view, "main")).toMatchObject({ keeps: false, commands: [] });
	});
});

describe("the form's rows", () => {
	it("save without the spaces around and the blank ones", () => {
		const key = { code: "KeyT", control: true, alt: false, shift: false, meta: false };
		expect(
			commandsOf([
				row({ name: " Dev ", command: " pnpm dev ", keeps_running: true }),
				row({}),
				row({ name: "Test", command: "pnpm test", key }),
			])
		).toEqual([DEV, { ...TEST, key }]);
	});

	it("go on as half ones, so the device says what's missing", () => {
		expect(commandsOf([row({ name: "Test" })])).toEqual([{ name: "Test", command: "" }]);
	});

	it("tell a change in any part, and in their order", () => {
		expect(sameCommands([DEV, TEST], [{ ...DEV }, { ...TEST, keeps_running: false }])).toBe(
			true
		);
		expect(sameCommands([DEV, TEST], [TEST, DEV])).toBe(false);
		expect(sameCommands([DEV], [{ ...DEV, keeps_running: false }])).toBe(false);
		const key = { code: "KeyT", control: true, alt: false, shift: false, meta: false };
		expect(sameCommands([TEST], [{ ...TEST, key }])).toBe(false);
	});
});

describe("what it offers", () => {
	const found: FoundCommand[] = [
		{ command: DEV, from: "package.json", runs: "vite", more: false },
		{ command: TEST, from: "package.json", runs: "vitest run", more: false },
	];

	it("leaves out what's in the list", () => {
		expect(offersFor(see(), "p1", "mac", found, [DEV]).map(({ command }) => command)).toEqual([
			TEST,
		]);
	});

	it("has the ones you keep on the project's other devices, named after them", () => {
		const lint = { name: "Lint", command: "pnpm lint" };
		const view = see([
			...commandEntities([]),
			{ entity: "device", ...device({ id: "box", name: "devbox" }) },
			{ entity: "device_link", ...link({ id: "l2", name: "devbox", device: "box" }) },
			{
				entity: "project_settings",
				project: "p1",
				device: "box",
				resume_on_restart: true,
				ignored_ports: [],
				git_author: null,
				commands: [lint, DEV],
			},
		]);
		expect(
			offersFor(view, "p1", "mac", found, []).map(({ command, from, runs }) => [
				command.name,
				from,
				runs,
			])
		).toEqual([
			["Lint", "devbox", null],
			["Dev", "devbox", null],
			["Test", "package.json", "vitest run"],
		]);
	});
});
