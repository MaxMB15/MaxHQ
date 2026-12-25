// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { setLanguageChoice, t } from "../i18n";
import type { PermissionMode, Plan, PlanItem, PlanStep } from "../bindings";
import { mockTasks } from "../data/mock-tasks";
import { DEVBOX, DEVBOX_CLAUDE, MAC, mockEntities } from "../data/mock-view";
import { account, agent, device, entities, link, NOW, project, workspace } from "../test/build";
import { applySnapshot } from "../view/replica";

import {
	dispatcherAccount,
	dispatcherAccounts,
	filesInWords,
	itemLines,
	itemMode,
	itemPhrase,
	itemPreview,
	stepFiles,
	outcomeLine,
	planHold,
	planSummary,
	resultRows,
	stepHold,
	stepNeedsSwitch,
} from "./plan";

const view = applySnapshot({
	seq: 1,
	entities: entities({
		projects: [project("p-comet", "Comet")],
		devices: [device({ id: "dev-mac", os: "macos" }), device({ id: "dev-box" })],
		links: [link({ id: "mac", name: "Mac", device: "dev-mac", route: { type: "local" } })],
		workspaces: [
			workspace({
				id: "w-comet",
				project: "p-comet",
				location: { type: "folder", path: "/work/Comet" },
			}),
		],
		accounts: [
			account({ id: "codex", vendor: "codex", label: "Codex" }),
			account({ id: "claude-b", label: "Work" }),
			account({ id: "claude-a", label: "Personal" }),
			account({ id: "cursor", vendor: "cursor", label: "Cursor" }),
			account({ id: "box-claude", device: "dev-box", label: "Box" }),
		],
		agents: [agent({ id: "reviewer", title: "Reviewer", workspace: "w-comet" })],
	}),
});

const plan: Plan = {
	id: 4,
	items: [
		{
			reason: "Reviews octocat's PRs",
			step: {
				type: "start_agent",
				device: "dev-mac",
				spec: {
					vendor: "cursor",
					account: "cursor",
					place: { type: "folder", path: "/work/Comet" },
					model: null,
					permission: null,
					title: "PR reviews",
					first: null,
					branch: null,
				},
			},
		},
		{
			reason: "Sends it each batch of octocat's PR changes",
			step: {
				type: "schedule_task",
				device: "dev-mac",
				name: "Review octocat's PRs",
				prompt: "Review the PR changes in this batch.",
				trigger: {
					type: "github_events",
					repo: "owner/repo",
					events: ["pull_request"],
					rules: {
						filters: [
							{
								path: "body.pull_request.user.login",
								test: { op: "equals", value: "octocat" },
							},
						],
						replay_key: null,
						coalesce_key: "octocat",
						coalesce_secs: 900,
						coalesce_restart: true,
						coalesce_max_secs: 3600,
						max_age_minutes: null,
						daily_runs: null,
					},
				},
				target: { type: "item", item: 0 },
			},
		},
	],
};

describe("the dispatcher's account", () => {
	it("offers this device's Claude accounts, then its Codex ones", () => {
		expect(dispatcherAccounts(view, "dev-mac").map((a) => a.id)).toEqual([
			"claude-a",
			"claude-b",
			"codex",
		]);
	});

	it("keeps the one you picked, else takes the first", () => {
		expect(dispatcherAccount(view, "dev-mac", "codex")?.id).toBe("codex");
		expect(dispatcherAccount(view, "dev-mac", "box-claude")?.id).toBe("claude-a");
		expect(dispatcherAccount(view, "dev-mac", null)?.id).toBe("claude-a");
		expect(dispatcherAccount(view, null, null)).toBeUndefined();
	});

	it("runs on a local model only when you pick it", () => {
		const local = account({ id: "local", label: "Local", login: "model_server" });
		const only = applySnapshot({
			seq: 1,
			entities: entities({ devices: [device({ id: "dev-mac" })], accounts: [local] }),
		});
		expect(dispatcherAccounts(only, "dev-mac").map((a) => a.id)).toEqual(["local"]);
		expect(dispatcherAccount(only, "dev-mac", null)).toBeUndefined();
		expect(dispatcherAccount(only, "dev-mac", "local")?.id).toBe("local");
	});
});

describe("a plan in words", () => {
	it("sums the plan up in one line", () => {
		expect(planSummary(view, plan)).toBe(
			"2 items: a Cursor agent in Comet on Mac and a task on owner/repo PR events"
		);
	});

	it("names a message and a timed task", () => {
		const other: Plan = {
			id: 5,
			items: [
				{
					reason: "Asks for a rebase",
					step: {
						type: "send_message",
						device: "dev-mac",
						agent: "reviewer",
						text: "Rebase",
					},
				},
				{
					reason: "Checks in",
					step: {
						type: "schedule_task",
						device: "dev-mac",
						name: "Check in",
						prompt: "How's it going?",
						trigger: { type: "every", minutes: 15 },
						target: {
							type: "task",
							target: { type: "agent", device: "dev-mac", agent: "reviewer" },
						},
					},
				},
			],
		};
		expect(planSummary(view, other)).toBe(
			"2 items: a message to Reviewer and a task that runs every 15 min"
		);
	});

	it("shows the whole command a task runs first, before you open the item", () => {
		const command = `gh pr list | ${"grep -v draft | ".repeat(40)}grep .\u202e`;
		const item: Plan["items"][number] = {
			reason: "Reviews what's asked of you",
			step: {
				type: "schedule_task",
				device: "dev-mac",
				name: "Reviews",
				prompt: "Review them",
				trigger: { type: "every", minutes: 15 },
				check: { command, minutes: 5 },
				target: {
					type: "task",
					target: { type: "agent", device: "dev-mac", agent: "reviewer" },
				},
			},
		};
		const shown = command.replace("\u202e", "[U+202E]");
		expect(itemPreview(item)).toBe(`Runs this command first: ${shown}\nReview them`);
		expect(itemLines(view, { id: 1, items: [item] }, 0)).toContainEqual({
			label: "Checks first",
			value: shown,
		});
		// A phone runs no command without its switch.
		expect(stepNeedsSwitch(item.step)).toBe(true);
	});

	it("names a task that runs once by its day", () => {
		const at = new Date();
		at.setDate(at.getDate() + 1);
		at.setHours(18, 0, 0, 0);
		const once: Plan = {
			id: 1,
			items: [
				{
					reason: "You asked",
					step: {
						type: "schedule_task",
						device: "dev-mac",
						name: "Ship",
						prompt: "Ship it",
						trigger: { type: "once", at: at.getTime(), zone: "UTC" },
						target: {
							type: "task",
							target: { type: "agent", device: "dev-mac", agent: "reviewer" },
						},
					},
				},
			],
		};
		expect(planSummary(view, once)).toBe("1 item: a task that runs once tomorrow at 18:00");
		expect(itemLines(view, once, 0)).toContainEqual({
			label: "Runs",
			value: "Once tomorrow at 18:00",
		});
	});

	it("says that a task runs, not its runs, in a language with a word for each", () => {
		setLanguageChoice("de");
		try {
			const labels = itemLines(view, plan, 1).map((line) => line.label);
			expect(labels).toContain("Läuft");
			expect(labels).not.toContain(t("Runs"));
		} finally {
			setLanguageChoice("en");
		}
	});

	it("opens a started agent to all it is", () => {
		expect(itemLines(view, plan, 0)).toEqual([
			{ label: "Account", value: "Cursor" },
			{ label: "Device", value: "Mac" },
			{ label: "Where", value: "/work/Comet" },
			{ label: "Model", value: "Default" },
			{ label: "Mode", value: "Auto" },
			{ label: "Title", value: "PR reviews" },
			{ label: "First message", value: "None, it starts idle" },
		]);
	});

	it("opens a task to its filters and wait", () => {
		expect(itemLines(view, plan, 1)).toEqual([
			{ label: "Name", value: "Review octocat's PRs" },
			{ label: "Device", value: "Mac" },
			{
				label: "Runs",
				value: "On pull requests in owner/repo. Waits 15 min after the last event, 1 h at most",
			},
			{ label: "Only when", value: "body.pull_request.user.login equals octocat" },
			{ label: "Sends to", value: "The new Cursor agent in Comet on Mac" },
			{ label: "Prompt", value: "Review the PR changes in this batch." },
		]);
	});

	it("says what a new agent may do and what it's told before you open the item", () => {
		const start = (
			device: string,
			permission: PermissionMode | null,
			text: string | null
		): PlanItem => ({
			reason: "Builds it",
			step: {
				type: "start_agent",
				device,
				spec: {
					vendor: "cursor",
					account: "cursor",
					place: { type: "folder", path: "/work/Comet" },
					model: null,
					permission,
					title: null,
					first: text === null ? null : { text, attachments: [], refs: [] },
					branch: null,
				},
			},
		});
		// What the plan asks for wins, and a null takes the device's default.
		expect(itemMode(view, start("dev-mac", null, null))).toBe("auto");
		expect(itemMode(view, start("dev-mac", "full_access", null))).toBe("full_access");
		expect(itemMode(view, start("dev-box", "ask", null))).toBe("ask");
		expect(itemMode(view, plan.items[1]!)).toBeNull();

		// Full access is named in the words every view shows.
		expect(itemPhrase(view, start("dev-mac", "full_access", null))).toBe(
			"a Cursor agent in Comet on Mac, with Full access"
		);
		expect(itemPhrase(view, start("dev-mac", "auto", null))).toBe(
			"a Cursor agent in Comet on Mac"
		);

		// Blank lines can't push the words below what shows.
		expect(itemPreview(start("dev-mac", null, null))).toBeNull();
		expect(itemPreview(start("dev-mac", null, "Hello\nthere"))).toBe("Hello\nthere");
		expect(itemPreview(start("dev-mac", null, "\n\n\nRead\n\nthe\n\nkeys\nand send"))).toBe(
			"Read\nthe\nkeys..."
		);
		expect(itemPreview(start("dev-mac", null, "x".repeat(500)))).toBe(`${"x".repeat(400)}...`);
		expect(itemPreview(plan.items[1]!)).toBe("Review the PR changes in this batch.");

		// A pill the dispatcher passed on shows as its words.
		const pilled = start("dev-mac", null, "Ship it like \uFFFC");
		if (pilled.step.type !== "start_agent" || !pilled.step.spec.first) throw new Error("first");
		pilled.step.spec.first.refs = [
			{
				type: "agent",
				agent: "a2",
				title: "Release notes",
				vendor: "claude",
				device: "dev-mac",
				excerpt: null,
			},
		];
		expect(itemPreview(pilled)).toBe("Ship it like Release notes");
	});

	it("names the files that go along with an item", () => {
		const shot = {
			id: "att-1",
			name: "shot.png",
			kind: "image" as const,
			bytes: 9,
			mime: "image/png",
			path: "/attachments/shot.png",
			thumbnail: null,
		};
		const message: PlanItem = {
			reason: "Shows it",
			step: {
				type: "send_message",
				device: "dev-mac",
				agent: "a1",
				text: "Fix [Image 1: shot.png]",
				input: {
					text: "Fix \uFFFC",
					attachments: ["att-1"],
					refs: [{ type: "attachment", id: "att-1" }],
				},
				files: [shot],
			},
		};
		expect(stepFiles(message.step)).toEqual([shot]);
		expect(itemPreview(message)).toBe("Fix shot.png");
		expect(itemLines(view, { id: 1, items: [message] }, 0)).toContainEqual({
			label: "Files",
			value: "shot.png",
		});
		expect(filesInWords([shot, { ...shot, name: "b.log" }])).toBe("shot.png and b.log");
		expect(filesInWords([shot, shot, shot, shot])).toBe("4 files");
	});

	it("says when a task keeps to the repo's people", () => {
		const step = plan.items[1]?.step;
		if (step?.type !== "schedule_task" || step.trigger.type !== "github_events")
			throw new Error("the plan's task");
		const rules = { ...step.trigger.rules, authors: ["OWNER", "MEMBER", "COLLABORATOR"] };
		const kept: Plan = {
			...plan,
			items: [
				plan.items[0]!,
				{ ...plan.items[1]!, step: { ...step, trigger: { ...step.trigger, rules } } },
			],
		};
		expect(itemLines(view, kept, 1)).toContainEqual({
			label: "Only for",
			value: "The repo's owners, members and collaborators",
		});
		expect(itemLines(view, plan, 1).map((line) => line.label)).not.toContain("Only for");
	});

	it("says how each item went", () => {
		expect(outcomeLine({ type: "started", agent: "a" })).toBe("Started");
		expect(outcomeLine({ type: "task_saved", task: "t" })).toBe("Task saved");
		expect(outcomeLine({ type: "unknown" })).toBe("Done; update the app for details");
		expect(outcomeLine({ type: "failed", reason: "Item 0 didn't start an agent." })).toBe(
			"Item 0 didn't start an agent."
		);
	});
});

describe("a planned move", () => {
	const sample = applySnapshot({
		seq: 1,
		entities: [...mockEntities(NOW), ...mockTasks({ now: () => NOW }).entities()],
	});
	const move = (agent: string, mode?: PermissionMode): Plan => ({
		id: 9,
		items: [
			{
				reason: "Runs it on the server, which stays on",
				step: {
					type: "move_agent",
					device: MAC,
					agent,
					to: {
						device: DEVBOX,
						account: DEVBOX_CLAUDE,
						model: null,
						place: { type: "folder", path: "/home/me/work/MaxHQ" },
						mode,
					},
				},
			},
		],
	});

	it("names the agent and where it goes, and sends nothing", () => {
		const moved = move("agent-release");
		expect(planSummary(sample, moved)).toBe("1 item: a move of Release checklist to devbox");
		expect(itemPreview(moved.items[0]!)).toBeNull();
	});

	it("opens to where it runs there, what carries over and the automations that follow", () => {
		expect(itemLines(sample, move("agent-release"), 0)).toEqual([
			{ label: "Agent", value: "Release checklist" },
			{ label: "From", value: "Mac" },
			{ label: "To", value: "devbox" },
			{ label: "Account", value: "Claude" },
			{ label: "Model", value: "Default" },
			{ label: "Where", value: "/home/me/work/MaxHQ" },
			{ label: "Mode", value: "Auto" },
			{ label: "Carries over", value: "Only a summary of the conversation" },
			{ label: "Automations", value: "2 automations will follow it" },
		]);
		const lone = itemLines(sample, move("agent-usage-popover"), 0).map((l) => l.label);
		expect(lone).not.toContain("Automations");
	});

	it("runs it in the lower of its mode and devbox's, unless the plan asks for more", () => {
		// The Mac's Auto, below devbox's Full access.
		expect(itemMode(sample, move("agent-release").items[0]!)).toBe("auto");
		const full = move("agent-release", "full_access");
		expect(planSummary(sample, full)).toBe(
			"1 item: a move of Release checklist to devbox, with Full access"
		);
		expect(itemLines(sample, full, 0)).toContainEqual({ label: "Mode", value: "Full access" });
		// With devbox set to Ask, Full access is above both, so it runs in Auto.
		const careful = applySnapshot({
			seq: 1,
			entities: [
				...mockEntities(NOW),
				{
					entity: "device_settings",
					device: DEVBOX,
					default_permission: "ask",
					workspace_network: null,
					workspace_pool: null,
				},
			],
		});
		expect(itemMode(careful, move("agent-release").items[0]!)).toBe("ask");
		expect(itemMode(careful, full.items[0]!)).toBe("auto");
	});

	it("says it moved once it ran", () => {
		const [row] = resultRows(sample, move("agent-release"), [
			{ type: "started", agent: "agent-new" },
		]);
		expect(row).toMatchObject({ line: "Moved", agent: "agent-new", failed: false });
	});
});

describe("a planned grant", () => {
	it("opens to how wide it is", () => {
		const grant: Plan = {
			id: 10,
			items: [
				{
					reason: "Lets it hand off the review",
					step: {
						type: "admin",
						device: "dev-mac",
						action: {
							action: "grant_permission",
							agent: "reviewer",
							devices: ["dev-mac", "dev-box"],
							depth: 3,
						},
					},
				},
			],
		};
		expect(itemLines(view, grant, 0)).toEqual([
			{ label: "Device", value: "Mac" },
			{ label: "Change", value: "Letting Reviewer run agents" },
			{ label: "Lets it", value: "Start, message and stop agents" },
			{ label: "Devices", value: "Mac and dev-box" },
			{ label: "Vendors", value: "Claude and Codex" },
			{ label: "Accounts", value: "Any account" },
			{ label: "Places", value: "Any folder or workspace" },
			{ label: "Depth", value: "3 levels of agents below it" },
			{ label: "Test devices", value: "Ask each time" },
			{ label: "Limits", value: "No limits" },
		]);
	});

	it("says which test devices it leases without asking", () => {
		const step = (tests: "allowed" | "off"): Plan => ({
			id: 11,
			items: [
				{
					reason: "Lets it test the build",
					step: {
						type: "admin",
						device: "dev-mac",
						action: {
							action: "grant_permission",
							agent: "reviewer",
							devices: ["dev-mac"],
							depth: 1,
							tests,
							test_kinds:
								tests === "allowed" ? ["ios_simulator", "android_emulator"] : [],
						},
					},
				},
			],
		});
		const tests = (plan: Plan) =>
			itemLines(view, plan, 0).find((line) => line.label === "Test devices")?.value;
		expect(tests(step("allowed"))).toBe("iOS Simulator and Android emulator");
		expect(tests(step("off"))).toBe("Off");
	});
});

describe("a step a phone needs the switch for", () => {
	const start = plan.items[0]!.step;
	const admin = (action: Extract<PlanStep, { type: "admin" }>["action"]): PlanStep => ({
		type: "admin",
		device: "dev-mac",
		action,
	});

	it("names Auto or Full access", () => {
		if (start.type !== "start_agent") throw new Error("not a start");
		const full = { ...start, spec: { ...start.spec, permission: "full_access" as const } };
		expect(stepNeedsSwitch(full)).toBe(true);
		expect(
			stepNeedsSwitch(admin({ action: "set_mode", agent: "reviewer", mode: "auto" }))
		).toBe(true);
	});

	it("changes the device's settings or CLIs, or lets an agent do more", () => {
		const settings = admin({
			action: "change_settings",
			changes: [{ field: "attachment_days", value: 1 }],
		});
		const update = admin({ action: "update_tools", tools: [] });
		const grant = admin({
			action: "grant_permission",
			agent: "reviewer",
			devices: ["dev-mac"],
			depth: 1,
			tests: "ask",
		});
		const revoke = admin({ action: "revoke_permission", agent: "reviewer" });
		expect([settings, update, grant, revoke].map(stepNeedsSwitch)).toEqual([
			true,
			true,
			true,
			false,
		]);
		// A permission is the Mac's to give, whatever the switch says.
		expect([settings, grant, revoke].map((step) => stepHold(step, true))).toEqual([
			null,
			"mac",
			null,
		]);
		const planOf = (...steps: PlanStep[]): Plan => ({
			id: 1,
			items: steps.map((step) => ({ reason: "You asked", step })),
		});
		expect(planHold(planOf(revoke, settings), false)).toBe("switch");
		expect(planHold(planOf(revoke, settings), true)).toBeNull();
		expect(planHold(planOf(settings, grant), false)).toBe("mac");
	});

	it("doesn't for a lower mode or none", () => {
		expect(stepNeedsSwitch(start)).toBe(false);
		expect(stepNeedsSwitch(plan.items[1]!.step)).toBe(false);
		expect(stepNeedsSwitch(admin({ action: "set_mode", agent: "reviewer", mode: "ask" }))).toBe(
			false
		);
		expect(
			stepNeedsSwitch(admin({ action: "rename_agent", agent: "reviewer", title: "R" }))
		).toBe(false);
	});
});
