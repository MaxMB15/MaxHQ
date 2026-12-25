// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import App from "@/App";
import { mockSource } from "@/data/mock-source";
import { settingsCard } from "@/test/settings";
import { type DataSource, NO_LIMITS } from "@maxhq/shared/data/source";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";

const renderApp = () => {
	const source = mockSource({ now: () => NOW, tick: false });
	render(
		<FixedNow value={NOW}>
			<App source={source} ui={createUiStore()} />
		</FixedNow>
	);
	return source;
};

const openAgent = async (title: RegExp) => {
	const nav = screen.getByRole("navigation", { name: "Agents" });
	const maxhq = await within(nav).findByRole("region", { name: "MaxHQ" });
	fireEvent.click(within(maxhq).getByRole("option", { name: title }));
	await screen.findByRole("heading", { level: 1, name: title });
};

const held = async (source: DataSource, agent: string) => {
	const listed = await source.listPermissions(null);
	return listed.status === "ok"
		? listed.data.find((p) => p.holder.kind === "agent" && p.holder.agent === agent)
		: undefined;
};

// The Access keys card, in the Permissions group.
const openAgentTools = async () => {
	await screen.findByRole("button", { name: "Settings" });
	return within(await settingsCard("Access keys"));
};

// Opens the agent's Agent access sheet from its menu.
const openAccess = async () => {
	fireEvent.click(screen.getByRole("button", { name: "More" }));
	fireEvent.click(await screen.findByRole("menuitem", { name: /Agent access/ }));
	return within(await screen.findByRole("dialog", { name: "Agent access" }));
};

type Scope = ReturnType<typeof within>;

// Shows the start rules, which the sheet keeps folded.
const openStartRules = (sheet: Scope) =>
	fireEvent.click(sheet.getByRole("button", { name: "Change start rules" }));

const pressed = (group: HTMLElement) =>
	within(group)
		.getAllByRole("button")
		.map((b) => b.getAttribute("aria-pressed"));

// Picks a choice in the Add agents or a project popover, by its title.
const addPick = async (sheet: Scope, title: string) => {
	fireEvent.click(sheet.getByRole("button", { name: "Add agents or a project" }));
	const popup = await waitFor(() => {
		const found = document.querySelector<HTMLElement>('[data-slot="popover-popup"]');
		expect(found).not.toBeNull();
		return found!;
	});
	fireEvent.click(within(popup).getByText(title, { exact: true }).closest("button")!);
	await waitFor(() => expect(document.querySelector('[data-slot="popover-popup"]')).toBeNull());
};

describe("the Agent access sheet", () => {
	it("shows where the agent may move without asking and takes it back", async () => {
		const source = renderApp();
		const takeBackMove = vi.spyOn(source, "takeBackMove");
		await openAgent(/Release checklist/);
		const sheet = await openAccess();
		const moves = within(await sheet.findByRole("region", { name: "Moves without asking" }));
		expect(moves.getByText("devbox")).toBeInTheDocument();
		fireEvent.click(moves.getByRole("button", { name: /^Take back moving Release checklist/ }));
		await waitFor(() =>
			expect(sheet.queryByRole("region", { name: "Moves without asking" })).toBeNull()
		);
		expect(takeBackMove).toHaveBeenCalledWith(
			"dev-mac",
			{ device: "dev-mac", agent: "agent-release" },
			"dev-devbox"
		);
	});

	it("gives a new grant its own agents, within the start rules picked", async () => {
		const source = renderApp();
		await openAgent(/Write the release notes/);
		expect(screen.queryByRole("button", { name: "Can run agents" })).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: "More" }));
		expect(await screen.findByRole("menuitem", { name: /Agent access/ })).toHaveTextContent(
			"None"
		);
		fireEvent.click(screen.getByRole("menuitem", { name: /Agent access/ }));
		const sheet = within(await screen.findByRole("dialog", { name: "Agent access" }));
		expect(pressed(sheet.getByRole("group", { name: "Agents it can reach" }))).toEqual([
			"true",
			"false",
			"false",
		]);
		expect(sheet.queryByRole("note")).toBeNull();
		expect(sheet.getByRole("switch", { name: "Start agents" })).not.toBeChecked();
		fireEvent.click(sheet.getByRole("switch", { name: "Start agents" }));
		expect(sheet.queryByRole("checkbox", { name: "Claude" })).toBeNull();
		openStartRules(sheet);
		expect(sheet.getByRole("checkbox", { name: "Claude" })).toBeChecked();
		fireEvent.click(sheet.getByRole("checkbox", { name: "Claude" }));
		fireEvent.change(sheet.getByLabelText("Agents at once"), { target: { value: "2" } });
		fireEvent.click(sheet.getByRole("button", { name: "Allow" }));

		expect(await screen.findByRole("button", { name: "Can run agents" })).toBeInTheDocument();
		expect(await held(source, "agent-release-notes")).toMatchObject({
			holder: { kind: "agent", agent: "agent-release-notes" },
			vendors: ["codex"],
			accounts: null,
			places: null,
			depth: 3,
			limits: { max_running: 2, max_started: null },
			reach: "own",
			picks: [],
			starts: true,
			tests: "ask",
			test_kinds: [],
		});
	});

	it("reaches the agents and projects picked, each at its level", async () => {
		const source = renderApp();
		await openAgent(/Write the release notes/);
		const sheet = await openAccess();
		fireEvent.click(sheet.getByRole("button", { name: "Picked" }));
		await addPick(sheet, "Release checklist");
		await addPick(sheet, "Project: MaxHQ");
		const agent = sheet.getByRole("group", { name: "Release checklist" });
		const project = sheet.getByRole("group", { name: "MaxHQ" });
		expect(pressed(agent)).toEqual(["true", "false"]);
		fireEvent.click(within(agent).getByRole("button", { name: "Can control" }));
		expect(pressed(agent)).toEqual(["false", "true"]);
		expect(pressed(project)).toEqual(["true", "false"]);
		fireEvent.click(sheet.getByRole("button", { name: "Allow" }));

		await screen.findByRole("button", { name: "Agent access" });
		expect(await held(source, "agent-release-notes")).toMatchObject({
			reach: "picked",
			picks: [
				{
					target: { type: "agent", agent: "agent-release", device: "dev-mac" },
					level: "control",
				},
				{ target: { type: "project", project: "proj-maxhq" }, level: "read" },
			],
			starts: false,
		});
	});

	it("drops a pick you remove", async () => {
		const source = renderApp();
		await openAgent(/Write the release notes/);
		const sheet = await openAccess();
		fireEvent.click(sheet.getByRole("button", { name: "Picked" }));
		await addPick(sheet, "Release checklist");
		await addPick(sheet, "Project: MaxHQ");
		fireEvent.click(sheet.getByRole("button", { name: "Remove Release checklist" }));
		expect(sheet.queryByRole("group", { name: "Release checklist" })).toBeNull();
		fireEvent.click(sheet.getByRole("button", { name: "Allow" }));

		await screen.findByRole("button", { name: "Agent access" });
		expect(await held(source, "agent-release-notes")).toMatchObject({
			reach: "picked",
			picks: [{ target: { type: "project", project: "proj-maxhq" }, level: "read" }],
		});
	});

	it("warns under All on its devices, and sends no picks with it", async () => {
		const source = renderApp();
		await openAgent(/Write the release notes/);
		const sheet = await openAccess();
		fireEvent.click(sheet.getByRole("button", { name: "Picked" }));
		await addPick(sheet, "Release checklist");
		fireEvent.click(sheet.getByRole("button", { name: "All on its devices" }));
		expect(sheet.getByRole("note")).toHaveTextContent(
			/^Reaches \d+ agents\. Write the release notes can read, message and stop any agent on /
		);
		expect(sheet.getByRole("note")).not.toHaveTextContent("made before");
		fireEvent.click(sheet.getByRole("button", { name: "Allow" }));

		await screen.findByRole("button", { name: "Agent access" });
		expect(await held(source, "agent-release-notes")).toMatchObject({
			reach: "all",
			picks: [],
		});
	});

	it("starts a new grant with Start agents off and test devices on ask", async () => {
		const source = renderApp();
		await openAgent(/Write the release notes/);
		const sheet = await openAccess();
		expect(sheet.getByRole("heading", { name: "Other agents" })).toBeInTheDocument();
		expect(sheet.getByRole("switch", { name: "Start agents" })).not.toBeChecked();
		expect(sheet.getByText("It reaches agents but doesn't start any.")).toBeInTheDocument();
		expect(sheet.queryByRole("button", { name: "Change start rules" })).toBeNull();
		const tests = within(sheet.getByRole("region", { name: "Test devices" }));
		expect(pressed(tests.getByRole("group", { name: "Test devices" }))).toEqual([
			"true",
			"false",
			"false",
		]);
		expect(tests.queryByRole("group", { name: "Test hosts" })).toBeNull();
		fireEvent.click(sheet.getByRole("button", { name: "Allow" }));

		expect(await screen.findByRole("button", { name: "Agent access" })).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Can run agents" })).toBeNull();
		expect(await held(source, "agent-release-notes")).toMatchObject({
			reach: "own",
			starts: false,
			tests: "ask",
			test_kinds: [],
			timed: [],
		});
	});

	it("names the reach of a grant made before reach when you save it", async () => {
		const source = renderApp();
		await openAgent(/Release checklist/);
		fireEvent.click(
			await screen.findByRole("button", { name: "Can run agents · Test devices" })
		);
		const sheet = within(await screen.findByRole("dialog", { name: "Agent access" }));
		expect(pressed(sheet.getByRole("group", { name: "Agents it can reach" }))).toEqual([
			"false",
			"false",
			"true",
		]);
		expect(sheet.getByRole("note")).toHaveTextContent(
			"It was made before you could narrow it. Pick what it reaches."
		);
		expect(await held(source, "agent-release")).not.toHaveProperty("reach");
		fireEvent.click(sheet.getByRole("button", { name: "Save" }));

		await waitFor(() =>
			expect(screen.queryByRole("dialog", { name: "Agent access" })).toBeNull()
		);
		expect(await held(source, "agent-release")).toMatchObject({
			reach: "all",
			picks: [],
			starts: true,
			tests: "allowed",
			test_kinds: ["ios_simulator", "android_emulator"],
		});
	});

	it("leases no test device unless you allow them and tick its kind", async () => {
		const source = renderApp();
		await openAgent(/Write the release notes/);
		const sheet = await openAccess();
		const tests = within(sheet.getByRole("region", { name: "Test devices" }));
		fireEvent.click(tests.getByRole("button", { name: "Allowed" }));
		expect(pressed(tests.getByRole("group", { name: "Test devices" }))).toEqual([
			"false",
			"true",
			"false",
		]);
		const kinds = within(tests.getByRole("group", { name: "Test hosts" }));
		expect(kinds.getAllByRole("checkbox").map((c) => c.getAttribute("aria-checked"))).toEqual([
			"false",
			"false",
			"false",
			"false",
		]);
		// Each kind names the devices that host it.
		const row = (kind: string) =>
			kinds.getByRole("checkbox", { name: kind }).closest("label")!.parentElement!;
		expect(row("iOS Simulator")).toHaveTextContent(/^iOS SimulatorMac$/);
		expect(row("iOS Simulator")).not.toHaveTextContent("devbox");
		expect(row("Linux")).toHaveTextContent(/devbox$/);
		fireEvent.click(kinds.getByRole("checkbox", { name: "Android emulator" }));
		fireEvent.click(sheet.getByRole("button", { name: "Allow" }));

		expect(
			await screen.findByRole("button", { name: "Can use test devices" })
		).toBeInTheDocument();
		expect(await held(source, "agent-release-notes")).toMatchObject({
			starts: false,
			tests: "allowed",
			test_kinds: ["android_emulator"],
		});
	});

	it("keeps the test hosts out of the start rules", async () => {
		renderApp();
		await openAgent(/Write the release notes/);
		const sheet = await openAccess();
		fireEvent.click(sheet.getByRole("switch", { name: "Start agents" }));
		openStartRules(sheet);
		expect(sheet.getByRole("checkbox", { name: "Claude" })).toBeInTheDocument();
		expect(sheet.queryByRole("group", { name: "Test hosts" })).toBeNull();
	});

	it("lists the rights allowed for a time, and removes one", async () => {
		const source = renderApp();
		void source.grantPermission({
			id: "perm-notes",
			holder: { kind: "agent", agent: "agent-release-notes" },
			home: "dev-mac",
			devices: ["dev-mac", "dev-devbox"],
			vendors: ["claude"],
			accounts: null,
			places: null,
			depth: 3,
			limits: NO_LIMITS,
			test_kinds: [],
			reach: "own",
			picks: [],
			starts: false,
			tests: "ask",
			timed: [
				{
					right: { type: "lease", kind: "ios_simulator", device: "dev-mac" },
					until: NOW + 90 * 60_000,
				},
				{ right: { type: "start", device: "dev-devbox" }, until: NOW + 30 * 60_000 },
			],
		});
		await openAgent(/Write the release notes/);
		fireEvent.click(await screen.findByRole("button", { name: "Agent access" }));
		const sheet = within(await screen.findByRole("dialog", { name: "Agent access" }));
		const timed = within(sheet.getByRole("region", { name: "Allowed for a time" }));
		const remove = timed.getAllByRole("button", { name: /^Remove / });
		expect(remove.map((b) => b.getAttribute("aria-label"))).toEqual([
			"Remove Starting agents on devbox",
			"Remove iOS Simulator leases on Mac",
		]);
		expect(timed.getAllByText(/^Until /)).toHaveLength(2);
		fireEvent.click(remove[0]!);
		expect(timed.queryByText("Starting agents on devbox")).toBeNull();
		fireEvent.click(sheet.getByRole("button", { name: "Save" }));

		await waitFor(() =>
			expect(screen.queryByRole("dialog", { name: "Agent access" })).toBeNull()
		);
		expect((await held(source, "agent-release-notes"))?.timed).toEqual([
			{
				right: { type: "lease", kind: "ios_simulator", device: "dev-mac" },
				until: NOW + 90 * 60_000,
			},
		]);
	});

	it("asks before an agent in a container reaches outside it, unless you pick another", async () => {
		const source = renderApp();
		await openAgent(/Write the release notes/);
		const sheet = await openAccess();
		fireEvent.click(sheet.getByRole("switch", { name: "Start agents" }));
		openStartRules(sheet);
		const containers = sheet.getByRole("group", { name: "Containers" });
		expect(pressed(containers)).toEqual(["true", "false", "false"]);
		fireEvent.click(within(containers).getByRole("button", { name: "Never" }));
		expect(pressed(containers)).toEqual(["false", "false", "true"]);
		fireEvent.click(sheet.getByRole("button", { name: "Allow" }));

		await screen.findByRole("button", { name: "Can run agents" });
		expect(await held(source, "agent-release-notes")).toMatchObject({
			leave_container: "never",
		});
	});

	it("says why a sheet can't be saved", async () => {
		renderApp();
		await openAgent(/Write the release notes/);
		const sheet = await openAccess();
		fireEvent.click(sheet.getByRole("switch", { name: "Start agents" }));
		openStartRules(sheet);
		fireEvent.click(sheet.getByRole("checkbox", { name: "Any account" }));
		fireEvent.click(sheet.getByRole("button", { name: "Allow" }));
		expect(sheet.getByRole("alert")).toHaveTextContent(
			"Pick at least one account, or allow any."
		);
	});

	it("revokes the grant an agent holds", async () => {
		const source = renderApp();
		await openAgent(/Release checklist/);
		fireEvent.click(
			await screen.findByRole("button", { name: "Can run agents · Test devices" })
		);
		const sheet = within(await screen.findByRole("dialog", { name: "Agent access" }));
		fireEvent.click(sheet.getByRole("button", { name: "Revoke" }));
		expect(
			sheet.getByText(
				"It can't start or reach other agents or use test devices after this without asking you."
			)
		).toBeInTheDocument();
		fireEvent.click(sheet.getByRole("button", { name: "Revoke" }));

		await waitFor(() =>
			expect(
				screen.queryByRole("button", { name: "Can run agents · Test devices" })
			).toBeNull()
		);
		expect(await held(source, "agent-release")).toBeUndefined();
	});
});

describe("who can reach an agent", () => {
	it("lists who reaches it and why, and lets another agent reach it", async () => {
		const source = renderApp();
		await openAgent(/Write the release notes/);
		fireEvent.click(screen.getByRole("button", { name: "More" }));
		const entry = await screen.findByRole("menuitem", { name: /Who can reach this agent/ });
		expect(entry).toHaveTextContent(/2$/);
		fireEvent.click(entry);
		const sheet = within(
			await screen.findByRole("dialog", { name: "Who can reach Write the release notes" })
		);
		const rows = () =>
			within(sheet.getByRole("list", { name: "Who can reach this agent" })).getAllByRole(
				"listitem"
			);
		expect(rows()).toHaveLength(2);
		expect(rows()[0]).toHaveTextContent("Release checklistCan control · started it");
		expect(rows()[1]).toHaveTextContent(/Can control · reaches all on /);
		expect(within(rows()[1]!).getByRole("button", { name: "Narrow" })).toBeInTheDocument();

		const another = within(sheet.getByRole("region", { name: "Let another agent reach it" }));
		fireEvent.click(another.getByRole("button", { name: "Can control" }));
		fireEvent.click(another.getByRole("button", { name: "Allow" }));
		await waitFor(() => expect(rows()).toHaveLength(3));
		expect(rows()[2]).toHaveTextContent("Can control · you picked it");

		const listed = await source.listPermissions(null);
		const made =
			listed.status === "ok"
				? listed.data.find((p) => p.picks?.some((pick) => pick.target.type === "agent"))
				: undefined;
		expect(made).toMatchObject({
			reach: "picked",
			starts: false,
			picks: [
				{
					target: { type: "agent", agent: "agent-release-notes" },
					level: "control",
				},
			],
		});

		fireEvent.click(within(rows()[2]!).getByRole("button", { name: "Remove" }));
		await waitFor(() => expect(rows()).toHaveLength(2));
	});
});

describe("the agent tools settings", () => {
	it("lists each key's file and copies the command that uses it", async () => {
		const writeText = vi.fn(() => Promise.resolve());
		Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
		renderApp();
		const keys = await openAgentTools();
		expect(
			await keys.findByText("/Users/dev/Library/Application Support/MaxHQ/keys/raycast.key")
		).toBeInTheDocument();
		const raycast = keys.getByText("raycast").closest("div")!.parentElement!;
		fireEvent.click(within(raycast).getByRole("button", { name: "Copy MCP command" }));
		expect(writeText).toHaveBeenCalledWith(
			"/Users/dev/.local/bin/maxd mcp --key-file '/Users/dev/Library/Application Support/MaxHQ/keys/raycast.key'"
		);
	});

	it("makes a key and shows where its file is", async () => {
		const source = renderApp();
		const keys = await openAgentTools();
		await keys.findByText("slack-bot");
		fireEvent.click(keys.getByRole("button", { name: "New access key…" }));
		fireEvent.change(keys.getByRole("textbox", { name: "Key name" }), {
			target: { value: "ci bot" },
		});
		fireEvent.click(keys.getByRole("button", { name: "Make key" }));
		expect(await keys.findByText(/^Use only letters/)).toBeInTheDocument();

		fireEvent.change(keys.getByRole("textbox", { name: "Key name" }), {
			target: { value: "ci-bot" },
		});
		fireEvent.click(keys.getByRole("button", { name: "Make key" }));
		expect(await keys.findByText(/^Made ci-bot\. Its file is \//)).toBeInTheDocument();
		expect(await keys.findByText("ci-bot")).toBeInTheDocument();
		const listed = await source.listKeys(null);
		expect(listed.status === "ok" && listed.data.map((k) => k.name)).toContain("ci-bot");
	});

	it("revokes a key", async () => {
		const source = renderApp();
		const keys = await openAgentTools();
		const slack = (await keys.findByText("slack-bot")).closest("div")!.parentElement!;
		fireEvent.click(within(slack).getByRole("button", { name: "Revoke" }));
		fireEvent.click(within(slack).getByRole("button", { name: "Revoke" }));
		await waitFor(() => expect(keys.queryByText("slack-bot")).toBeNull());
		const listed = await source.listKeys(null);
		expect(listed.status === "ok" && listed.data.map((k) => k.name)).toEqual(["raycast"]);
	});

	it("lists every grant under a banner while they reach every agent, and opens one", async () => {
		const source = renderApp();
		await openAgentTools();
		const grants = within(
			screen.getByRole("region", { name: "Agents allowed to run or reach agents" })
		);
		const table = within(await grants.findByRole("table"));
		expect(table.getAllByRole("columnheader").map((h) => h.textContent)).toEqual([
			"Who",
			"Starts agents",
			"Reaches",
			"Test devices",
			"Expires",
		]);
		expect(grants.getByRole("note")).toHaveTextContent(
			"3 grants reach every agent on their devices. They were made before you could narrow them. Open one to pick what it reaches."
		);
		const row = table.getByRole("rowheader", { name: "Release checklist" }).closest("tr")!;
		expect(within(row).getAllByRole("cell")[1]).toHaveTextContent(/^All on /);

		fireEvent.click(within(row).getByRole("button", { name: "Release checklist" }));
		const sheet = within(await screen.findByRole("dialog", { name: "Agent access" }));
		fireEvent.click(sheet.getByRole("button", { name: "Revoke" }));
		expect(
			sheet.getByText(
				"It can't start or reach other agents or use test devices after this without asking you."
			)
		).toBeInTheDocument();
		expect(await held(source, "agent-release")).toBeDefined();
		fireEvent.click(sheet.getByRole("button", { name: "Revoke" }));
		await waitFor(() =>
			expect(screen.queryByRole("dialog", { name: "Agent access" })).toBeNull()
		);
		await waitFor(() =>
			expect(table.queryByText("Release checklist", { selector: "button" })).toBeNull()
		);
		expect(await held(source, "agent-release")).toBeUndefined();
		expect(grants.getByRole("note")).toHaveTextContent(/^2 grants reach every agent/);
	});

	it("drops the banner once no grant reaches every agent", async () => {
		const source = renderApp();
		const listed = await source.listPermissions(null);
		if (listed.status !== "ok") throw new Error("no permissions");
		for (const permission of listed.data)
			await source.grantPermission({ ...permission, reach: "own", picks: [], starts: true });
		await openAgentTools();
		const grants = within(
			screen.getByRole("region", { name: "Agents allowed to run or reach agents" })
		);
		await grants.findByRole("table");
		expect(grants.queryByRole("note")).toBeNull();
	});

	it("saves the depth new permissions start with", async () => {
		const source = renderApp();
		await openAgentTools();
		const defaults = within(screen.getByRole("region", { name: "New permissions" }));
		fireEvent.change(await defaults.findByLabelText("Depth"), { target: { value: "2" } });
		fireEvent.click(defaults.getByRole("button", { name: "Save defaults" }));
		expect(await defaults.findByText("Saved")).toBeInTheDocument();
		expect((await source.agentDefaults()).depth).toBe(2);
	});
});
