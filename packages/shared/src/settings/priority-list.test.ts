// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import { type Account, type ModelChoice, ROUTING_SINCE, type RouteStep } from "../bindings";
import type { ActionResult } from "../data/source";
import { emptyChoices, resolve } from "../new-agent/spec";
import { account, agent, device, entities, link, NOW, project, workspace } from "../test/build";
import { applySnapshot } from "../view/replica";

import {
	addOptions,
	agentList,
	filledRouting,
	keepOptions,
	listFor,
	listKind,
	listKinds,
	ownFrom,
	pickedSteps,
	routesAgents,
	sameRouting,
	saveProjectSteps,
	stepRows,
	suggestedSteps,
	firstPlans,
	withAccount,
	withChoice,
	withMoved,
	without,
} from "./priority-list";

const model = (id: string, label: string, standard = false): ModelChoice => ({
	id,
	label,
	default: standard,
	efforts: ["low", "high"],
	default_effort: "high",
});

const CLAUDE = account({
	id: "claude",
	device: "mac",
	plan: "max",
	by_use: false,
	models: [model("opus", "Opus 5.6", true), model("sonnet", "Sonnet 5.6")],
});
const CODEX = account({
	id: "codex",
	device: "mac",
	vendor: "codex",
	plan: "pro",
	by_use: false,
	email: "me@example.com",
	usage: {
		checked_at: NOW,
		source: "codex_app_server",
		windows: [
			{ scope: null, window_minutes: 300, used_percent: 100, resets_at: NOW + 60 * 60_000 },
		],
	},
});
const ACP = account({ id: "gemini", device: "mac", vendor: "acp", label: "Gemini" });

const view = ({
	protocol = ROUTING_SINCE,
	accounts = [CODEX, ACP, CLAUDE],
	steps = [],
	on = true,
	own,
}: {
	protocol?: number;
	accounts?: Account[];
	steps?: RouteStep[];
	on?: boolean;
	own?: RouteStep[] | null;
} = {}) =>
	applySnapshot({
		seq: 1,
		entities: [
			...entities({
				devices: [device({ id: "mac", name: "Mac", os: "macos" })],
				links: [link({ id: "local", device: "mac", protocol })],
				projects: [project("p1", "notes-app")],
				workspaces: [workspace({ id: "w1", device: "mac", project: "p1" })],
				accounts,
			}),
			{
				entity: "device_settings",
				device: "mac",
				default_permission: "ask",
				workspace_network: null,
				workspace_pool: null,
				routing: { on, steps },
			},
			...(own === undefined
				? []
				: [
						{
							entity: "project_settings" as const,
							project: "p1",
							device: "mac",
							resume_on_restart: true,
							ignored_ports: [],
							git_author: null,
							routing: own,
						},
					]),
		],
	});

describe("a priority list", () => {
	it("is off until you turn it on, and then uses up the plan you pick first", () => {
		const off = view({ on: false, steps: [{ account: "codex" }], own: [{ account: "codex" }] });
		expect(listFor(off, "p1", "mac")).toEqual([]);
		expect(agentList(off, agent({ id: "a1", workspace: "w1", control: "held" }))).toBeNull();

		// Codex has the most left of its week, so it's offered first.
		const week = (used_percent: number): Account["usage"] => ({
			checked_at: NOW,
			source: "claude_cache",
			windows: [{ scope: null, window_minutes: 10_080, used_percent, resets_at: null }],
		});
		const now = view({
			accounts: [
				{ ...CLAUDE, usage: week(80) },
				{ ...CODEX, usage: week(5) },
			],
		});
		const first = firstPlans(now, "mac");
		expect(first.map((one) => one.label)).toEqual([
			"Use up Codex Pro first",
			"Use up Claude Max first",
		]);
		expect(first[0]!.steps).toEqual([{ account: "codex" }, { account: "claude" }]);
		expect(firstPlans(view({ accounts: [CLAUDE] }), "mac")).toEqual([]);

		// A project and an agent get the same in one pick.
		const pick = listKinds(now, "mac", "Mac").find((one) => one.label.includes("Codex"))!;
		expect(pickedSteps(now, "mac", pick.value, [])).toEqual(first[0]!.steps);
		expect(pickedSteps(now, "mac", "device", [])).toBeNull();
		expect(pickedSteps(now, "mac", "none", [])).toEqual([]);
		expect(pickedSteps(now, "mac", "own", [{ account: "claude" }])).toEqual([
			{ account: "claude" },
		]);
	});

	it("is suggested from the plans you have, never from an agent you added", () => {
		expect(suggestedSteps(view(), "mac")).toEqual([
			{ account: "claude" },
			{ account: "codex" },
		]);
		const twice = account({ ...CLAUDE, id: "claude-2" });
		expect(suggestedSteps(view({ accounts: [CLAUDE, twice] }), "mac")).toEqual([
			{ account: "claude" },
		]);
	});

	it("leaves what costs money by use to you, and says so", () => {
		const runs = (id: string, by_use?: boolean) =>
			account({
				id,
				device: "mac",
				login: "model_server",
				model_server: `${id}-server`,
				models: [model("glm", "GLM", true)],
				by_use,
			});
		const [cloud, local] = [runs("cloud", true), runs("local", false)];
		const plans = [{ account: "claude" }, { account: "codex" }];
		const paid = view({ accounts: [CLAUDE, CODEX, cloud] });
		expect(suggestedSteps(paid, "mac")).toEqual(plans);
		expect(firstPlans(paid, "mac").flatMap((one) => one.steps)).not.toContainEqual(
			expect.objectContaining({ account: "cloud" })
		);
		// One on hardware you run costs nothing more, and one that doesn't say may.
		const free = view({ accounts: [CLAUDE, CODEX, cloud, local] });
		expect(suggestedSteps(free, "mac")).toEqual([...plans, { account: "local" }]);
		const unsaid = view({ accounts: [CLAUDE, CODEX, runs("server")] });
		expect(suggestedSteps(unsaid, "mac")).toEqual(plans);

		// Added by hand, it says you know, and the list says what it costs.
		const option = addOptions(paid, "mac", plans).find((one) => one.value === "cloud");
		expect(option?.detail).toBe("Costs money by use");
		const added = withAccount(paid, plans, cloud);
		expect(added[2]).toEqual({ account: "cloud", by_use: true });
		expect(withChoice(added, 2, { model: "glm" })[2]!.by_use).toBe(true);
		const notes = (steps: RouteStep[]) => stepRows(paid, steps, NOW).map((row) => row.note);
		expect(notes(added)[2]).toBe("Costs money by use");
		expect(notes([{ account: "cloud" }])[0]).toMatch(/^It costs money by use, so no agent/);
	});

	it("takes an API key as one that costs money, and suggests no sign-in that doesn't say", () => {
		const key = { ...CODEX, plan: null, email: null, usage: null, by_use: true };
		const keyed = view({ accounts: [CLAUDE, { ...key, models: CLAUDE.models }] });
		expect(suggestedSteps(keyed, "mac")).toEqual([{ account: "claude" }]);
		expect(firstPlans(keyed, "mac")).toEqual([]);
		expect(withAccount(keyed, [], key)).toEqual([{ account: "codex", by_use: true }]);

		// Nobody knows what this one costs. By hand it goes in as it is.
		const unsaid = { ...CODEX, by_use: undefined };
		const unknown = view({ accounts: [CLAUDE, unsaid] });
		expect(suggestedSteps(unknown, "mac")).toEqual([{ account: "claude" }]);
		expect(withAccount(unknown, [], unsaid)).toEqual([{ account: "codex" }]);
	});

	it("shows each step with its choices and whether it's used up", () => {
		const steps: RouteStep[] = [
			{ account: "claude" },
			{ account: "claude", model: "sonnet", effort: "low" },
			{ account: "codex" },
			{ account: "gone" },
		];
		const rows = stepRows(view(), steps, NOW);
		expect(rows.map((row) => row.name)).toEqual([
			"Claude Max",
			"Claude Max",
			"Codex Pro",
			"An account that's gone",
		]);
		expect(rows[0]!.models.map((option) => option.value)).toEqual(["", "opus"]);
		expect(rows[1]!.effort).toBe("low");
		expect(rows.map((row) => row.note !== null)).toEqual([false, false, true, true]);
		expect(rows[2]!.note).toMatch(/^Used up until /);
		expect(rows[3]!.efforts).toEqual([]);
	});

	it("takes an account again on a model it doesn't have yet", () => {
		const now = view();
		const once = withAccount(now, [], CLAUDE);
		expect(once).toEqual([{ account: "claude" }]);
		const twice = withAccount(now, once, CLAUDE);
		expect(twice).toEqual([{ account: "claude" }, { account: "claude", model: "sonnet" }]);
		expect(withAccount(now, twice, CLAUDE)).toEqual(twice);
		expect(addOptions(now, "mac", twice).map((option) => option.value)).toEqual([
			"codex",
			"gemini",
		]);
	});

	it("changes one step at a time", () => {
		const steps: RouteStep[] = [{ account: "a", effort: "low" }, { account: "b" }];
		expect(withMoved(steps, 1, -1)).toEqual([steps[1], steps[0]]);
		expect(without(steps, 0)).toEqual([steps[1]]);
		expect(withChoice(steps, 0, { model: "opus" })).toEqual([
			{ account: "a", model: "opus" },
			{ account: "b" },
		]);
		expect(withChoice(steps, 0, { effort: "" })[0]).toEqual({ account: "a" });
		const spare = withChoice(steps, 1, { spare: true });
		expect(spare[1]).toEqual({ account: "b", spare: true });
		expect(withChoice(spare, 1, { spare: false })).toEqual(steps);
	});

	it("reads what a device leaves out as the defaults", () => {
		const filled = filledRouting({ keep_percent: 7 });
		expect(filled).toMatchObject({ steps: [], keep_percent: 7, room_percent: 20 });
		expect(sameRouting(undefined, {})).toBe(true);
		expect(sameRouting(undefined, { steps: [{ account: "a" }] })).toBe(false);
		expect(keepOptions(7).map((option) => option.value)).toContain("7");
	});

	it("needs a maxd that moves agents", () => {
		expect(routesAgents(view(), "mac")).toBe(true);
		const old = view({ protocol: ROUTING_SINCE - 1, steps: [{ account: "claude" }] });
		expect(routesAgents(old, "mac")).toBe(false);
		expect(listFor(old, "p1", "mac")).toEqual([]);
	});

	it("comes from the project first, and an empty one there means none", () => {
		const steps: RouteStep[] = [{ account: "codex" }];
		const own: RouteStep[] = [{ account: "claude" }];
		expect(listFor(view({ steps }), "p1", "mac")).toEqual(steps);
		expect(listFor(view({ steps, own }), "p1", "mac")).toEqual(own);
		expect(listFor(view({ steps, own: [] }), "p1", "mac")).toEqual([]);
		expect([null, [], own].map(listKind)).toEqual(["device", "none", "own"]);
		expect(ownFrom(view({ steps }), null, "mac")).toEqual(steps);
		expect(ownFrom(view(), null, "mac")).toEqual(suggestedSteps(view(), "mac"));
	});

	it("gives an agent's editor its own list and what one starts from", () => {
		const steps: RouteStep[] = [{ account: "codex" }];
		const held = agent({ id: "a1", workspace: "w1", control: "held" });
		expect(agentList(view({ steps }), held)).toMatchObject({ steps: null, from: steps });
		expect(agentList(view(), agent({ id: "a2", workspace: "w1", parent: "a1" }))).toBeNull();
	});

	it("says why a project's list didn't save", async () => {
		const refused: ActionResult = {
			status: "ok",
			data: { status: "refused", reason: "The disk is full" },
		};
		const setProjectRouting = vi.fn(async () => refused);
		const said = await saveProjectSteps({ setProjectRouting }, "p1", "mac", []);
		expect(said).toContain("The disk is full");
		expect(setProjectRouting).toHaveBeenCalledWith("mac", "p1", []);
	});

	it("says what a new agent starts on until you pick", () => {
		const steps: RouteStep[] = [{ account: "claude", model: "sonnet" }, { account: "codex" }];
		const choices = emptyChoices("p1");
		const first = resolve(view({ steps }), choices);
		expect([first.account?.id, first.model]).toEqual(["claude", "sonnet"]);
		const picked = resolve(view({ steps }), { ...choices, account: "codex" });
		expect(picked.account?.id).toBe("codex");
	});
});
