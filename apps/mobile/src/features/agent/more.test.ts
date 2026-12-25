// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import {
	type Agent,
	AGENT_LIMITS_SINCE,
	type AgentId,
	EFFORT_SINCE,
	type Entity,
	type ListeningPort,
	QUEUED_SWITCH_SINCE,
	type SwitchAsk,
	type ToolInfo,
} from "@maxhq/shared/bindings";
import { switchLook } from "@maxhq/shared/agent-view/switching";
import type { ActionResult } from "@maxhq/shared/data/source";
import { keptConsent } from "@maxhq/shared/settings/auto-mode";
import { pullLink } from "@maxhq/shared/test/pulls";
import {
	account,
	agent,
	device,
	entities,
	link,
	NOW,
	project,
	workspace,
} from "@maxhq/shared/test/build";
import { createRenames, shownTitle } from "@maxhq/shared/ui/rename-agent";
import { applySnapshot } from "@maxhq/shared/view/replica";
import { createViewStore } from "@maxhq/shared/view/store";

import type { Choice, SheetPage } from "../../ui/choose";
import { chipLook } from "./limits";
import {
	commandOffers,
	copyOutSheet,
	createRenameDialog,
	effortPick,
	MORE_LABEL,
	MORE_PLACES,
	type MoreChoice,
	type MorePick,
	type CliActs,
	modelSheet,
	moreChoices,
	morePage,
	permissionSheet,
	pickPermission,
	runControl,
	stopQuestion,
	switchSheet,
} from "./more";

// A Claude agent MaxHQ holds, with a Codex login on the same Mac to move to.
const held = agent({
	id: "h",
	title: "Fix the flaky test",
	control: "held",
	account: "claude",
	session: "s1",
	model: "opus",
	permission: { requested: "ask", effective: null },
});
const cliActs = (lets = true) =>
	({ lets, update: vi.fn(), open: vi.fn(), restart: vi.fn() }) satisfies CliActs;

const controls = (over: Partial<Agent> = {}, more: Entity[] = []) => {
	const target = { ...held, ...over };
	const view = applySnapshot({
		seq: 1,
		entities: [
			...entities({
				agents: [target],
				workspaces: [workspace({ id: "w1" })],
				devices: [device({ id: "dev-mac", name: "devbox" })],
				accounts: [
					account({
						id: "claude",
						models: [
							{ id: "sonnet", label: "Sonnet", default: true },
							{ id: "opus", label: "Opus", default: false },
						],
					}),
					account({ id: "codex", vendor: "codex", label: "Codex", plan: "plus" }),
				],
			}),
			...more,
		],
	});
	return { view, agent: target };
};

// The rows of a page, across its groups.
const rows = (page: SheetPage): Choice[] =>
	page.sections.flatMap((section) => [...section.choices]);
// A row as a short line: its label, its chip, and whether it's checked or grayed.
const line = (c: Choice) =>
	`${c.label}${c.note ? ` [${c.note}]` : ""}${c.checked ? ", checked" : ""}${c.disabled ? ", grayed" : ""}`;
const labels = (page: SheetPage) => rows(page).map(line);

// What each choice on the More page does, as plain picks that say which ran.
const plainPicks = (ran: MoreChoice[]): Record<MoreChoice, MorePick> => {
	const picks = {} as Record<MoreChoice, MorePick>;
	for (const what of Object.keys(MORE_LABEL) as MoreChoice[])
		picks[what] = { pick: () => void ran.push(what) };
	return picks;
};

const setup = (answer: ActionResult = { status: "ok", data: { status: "done" } }) => {
	const calls: [AgentId, string][] = [];
	const source = {
		renameAgent: async (id: AgentId, title: string) => {
			calls.push([id, title]);
			return answer;
		},
	};
	const view = createViewStore();
	view.setState({
		view: applySnapshot({
			seq: 1,
			entities: entities({ agents: [agent({ id: "a", title: "Fix the flaky test" })] }),
		}),
	});
	const renames = createRenames(source, view);
	const current = () => view.getState().view.tables.agent.get("a")!;
	const dialog = createRenameDialog(renames);
	return { calls, renames, current, dialog };
};

// A Codex agent at High, on a Mac whose maxd speaks `protocol`.
const atEffort = (protocol: number) => {
	const target = agent({
		id: "x",
		vendor: "codex",
		control: "held",
		account: "codex",
		model: "gpt-sol",
		effort: "high",
	});
	const view = applySnapshot({
		seq: 1,
		entities: entities({
			agents: [target],
			workspaces: [workspace({ id: "w1" })],
			links: [link({ id: "local", device: "dev-mac", protocol })],
			accounts: [
				account({
					id: "codex",
					vendor: "codex",
					models: [
						{
							id: "gpt-sol",
							label: "GPT Sol",
							default: true,
							efforts: ["low", "medium", "high"],
							default_effort: "medium",
						},
					],
				}),
			],
		}),
	});
	return { view, agent: target };
};

// A port the held agent opened, as the view lists it.
const port = (id: string, number: number, over: Partial<ListeningPort> = {}): Entity => ({
	entity: "listening_port",
	id,
	workspace: "w1",
	agent: held.id,
	port: number,
	bind: { type: "any" },
	process: { pid: 412, name: "vite", command: "pnpm dev" },
	url_hint: null,
	first_seen: NOW - 4000,
	gone_since: null,
	...over,
});

describe("the More sheet", () => {
	it("offers Effort where the model lists levels and the maxd sets them", () => {
		const now = atEffort(EFFORT_SINCE);
		expect(moreChoices(now.view, now.agent)).toContain("effort");
		const old = atEffort(EFFORT_SINCE - 1);
		expect(moreChoices(old.view, old.agent)).not.toContain("effort");
	});

	it("lists the levels side by side with the agent's own and the model's default", () => {
		const { view, agent: target } = atEffort(EFFORT_SINCE);
		const pick = effortPick(view, target);
		expect(pick.message).toBe("Runs at High.");
		expect(pick.current).toBe("high");
		expect(pick.levels.map((level) => [level.label, level.isDefault])).toEqual([
			["Low", false],
			["Medium", true],
			["High", false],
		]);
	});

	it("shows the model's default for an agent that names no level", () => {
		const { view, agent: target } = atEffort(EFFORT_SINCE);
		const pick = effortPick(view, { ...target, effort: null });
		expect(pick.message).toBe("Runs at Medium.");
		expect(pick.current).toBe("medium");
	});

	it("offers the controls of an agent MaxHQ holds, and what reads for one it watches", () => {
		const { view, agent: target } = controls();
		expect(moreChoices(view, target).map((c) => MORE_LABEL[c])).toEqual([
			"Find",
			"Your prompts",
			"Rename",
			"Permission",
			"Model",
			"Link a pull request",
			"Details",
			"Changes",
			"Ports and processes",
			"Copy and export",
			"Agent access",
			"Move to…",
			"Stop agent",
			"Delete agent",
		]);
		const watched = controls({ control: "observed", permission: null, session: null });
		expect(moreChoices(watched.view, watched.agent)).toEqual([
			"find",
			"prompts",
			"rename",
			"link",
			"details",
			"changes",
			"running",
			"copyOut",
			"access",
		]);
	});

	it("offers Memory and CPU after Ports and processes, once the device measures agents", () => {
		const at = (protocol: number, target: Agent = held) =>
			applySnapshot({
				seq: 1,
				entities: entities({
					agents: [target],
					workspaces: [workspace({ id: "w1" })],
					links: [link({ id: "local", device: "dev-mac", protocol })],
				}),
			});
		const choices = moreChoices(at(AGENT_LIMITS_SINCE), held);
		expect(choices.slice(choices.indexOf("running"), choices.indexOf("running") + 2)).toEqual([
			"running",
			"usage",
		]);
		expect(MORE_LABEL.usage).toBe("Memory and CPU");
		expect(moreChoices(at(AGENT_LIMITS_SINCE - 1), held)).not.toContain("usage");
		const watched = { ...held, control: "observed" } as Agent;
		expect(moreChoices(at(AGENT_LIMITS_SINCE, watched), watched)).not.toContain("usage");
	});

	it("offers Agent access for every agent, after Copy and export", () => {
		const { view, agent: target } = controls();
		const choices = moreChoices(view, target);
		expect(choices[choices.indexOf("copyOut") + 1]).toBe("access");
		expect(MORE_LABEL.access).toBe("Agent access");
	});

	it("offers Sub-agents for a lead that has some, and no Move for one that moved", () => {
		const { view, agent: target } = controls();
		const lead = applySnapshot({
			seq: 1,
			entities: entities({
				agents: [target, agent({ id: "sub", parent: target.id, control: "held" })],
				workspaces: [workspace({ id: "w1" })],
			}),
		});
		expect(moreChoices(lead, target)).toContain("subAgents");
		const moved = {
			...target,
			moved: { to: { device: "devbox", agent: "h2" }, from: null },
		} as Agent;
		expect(moreChoices(view, moved)).not.toContain("move");
	});

	it("copies the session ID when the CLI gave one, then exports or copies the conversation", () => {
		const picked: string[] = [];
		const page = copyOutSheet({ ...held, vendor_session_id: "abc-123" }, (what) =>
			picked.push(what)
		);
		expect(page.title).toBe("Copy and export");
		expect(page.subtitle).toBe("abc-123");
		expect(rows(page).map((c) => [c.label, c.icon])).toEqual([
			["Copy session ID", "copy"],
			["Export as Markdown…", "export"],
			["Copy as Markdown", "copy"],
		]);
		for (const choice of rows(page)) choice.pick?.();
		expect(picked).toEqual(["session", "file", "copy"]);
		const none = copyOutSheet({ ...held, vendor_session_id: null }, () => {});
		expect(none.subtitle).toBeUndefined();
		expect(labels(none)).toEqual(["Export as Markdown…", "Copy as Markdown"]);
	});

	it("offers Link a pull request only while no PR shows on the agent", () => {
		const linked = controls({ pulls: [pullLink(7)] });
		expect(moreChoices(linked.view, linked.agent)).not.toContain("link");
		const dismissed = controls({ pulls: [pullLink(7, "dismissed")] });
		expect(moreChoices(dismissed.view, dismissed.agent)).toContain("link");
	});

	it("leaves Stop agent out once its device is out of reach", () => {
		const { view, agent: target } = controls({
			link: { state: "down", reason: "unreachable", since: null },
		});
		expect(moreChoices(view, target)).toEqual([
			"find",
			"prompts",
			"rename",
			"permission",
			"model",
			"link",
			"details",
			"changes",
			"running",
			"copyOut",
			"access",
			"move",
			"delete",
		]);
	});

	it("lists the permission modes the desktop lists, with what each does and the running one checked", () => {
		const { view, agent: target } = controls();
		const picked: string[] = [];
		const page = permissionSheet(view, target, target.permission!, (mode) => picked.push(mode));
		expect(page.title).toBe("Permission mode");
		expect(page.subtitle).toBe("Runs as Ask first.");
		expect(page.footer).toBeUndefined();
		expect(labels(page)).toEqual([
			"Ask first, checked",
			"Accept edits",
			"Auto",
			"Plan only",
			"Full access",
		]);
		// Each says what it does, and Auto that it runs the repo's own scripts.
		expect(rows(page).every((c) => c.detail)).toBe(true);
		expect(rows(page)[2]!.detail).toMatch(/test, build and lint scripts/);
		// The one it runs in is picked already, so picking it sends nothing.
		rows(page)[0]!.pick?.();
		rows(page)[2]!.pick?.();
		expect(picked).toEqual(["auto"]);
	});

	it("grays Auto and Full access, and says where to turn them on, while the switch is off", () => {
		const { view, agent: target } = controls();
		const page = permissionSheet(view, target, target.permission!, () => {}, false);
		expect(page.subtitle).toBe("Runs as Ask first.");
		expect(labels(page)).toEqual([
			"Ask first, checked",
			"Accept edits",
			"Auto [Needs the switch], grayed",
			"Plan only",
			"Full access [Needs the switch], grayed",
		]);
		expect(page.footer).toBe(
			"To pick Auto or Full access from the phone, turn on Let this phone do everything for this device in the Mac's Settings, under Phones."
		);
	});

	it("grays the modes Codex can't run in and says when the CLI runs another", () => {
		const { view, agent: target } = controls({
			vendor: "codex",
			account: "codex",
			permission: { requested: "plan", effective: "ask" },
		});
		const page = permissionSheet(view, target, target.permission!, () => {});
		expect(page.subtitle).toMatch(/^Runs as Ask first\. You asked for Plan only\./);
		const plan = rows(page).find((c) => c.label === "Plan only")!;
		expect(line(plan)).toBe("Plan only [Not in Codex], grayed");
		// The chip says why, in place of what it would do.
		expect(plan.detail).toBeUndefined();
	});

	it("asks before Auto the first time, and not once you said yes", () => {
		const { view, agent: target } = controls();
		let kept: string | null = null;
		const consent = keptConsent({
			read: () => kept,
			write: (value) => {
				kept = value;
			},
		});
		const set: string[] = [];
		let answer = false;
		const ask = vi.fn((yes: () => void) => {
			if (answer) yes();
		});
		const page = permissionSheet(
			view,
			target,
			target.permission!,
			pickPermission(consent, ask, (mode) => set.push(mode))
		);
		const auto = rows(page)[2]!;
		auto.pick?.();
		expect(ask).toHaveBeenCalledTimes(1);
		expect(set).toEqual([]);
		answer = true;
		auto.pick?.();
		auto.pick?.();
		rows(page)[1]!.pick?.();
		expect(ask).toHaveBeenCalledTimes(2);
		expect(set).toEqual(["auto", "auto", "accept_edits"]);
	});

	it("lists the account's models, then the plans to move to as a group that opens their models", () => {
		const { view, agent: target } = controls();
		const picked: [string, string | undefined][] = [];
		const page = modelSheet(
			view,
			target,
			(model, to) => picked.push([model, to]),
			() => {},
			cliActs()
		);
		expect(page.title).toBe("Model");
		expect(page.subtitle).toBe("Runs Opus on Claude Max.");
		expect(page.sections.map((s) => [s.title, s.choices.map(line)])).toEqual([
			[undefined, ["Sonnet [Default]", "Opus, checked"]],
			["Move to another plan", ["Codex Plus"]],
		]);
		const [models, moves] = page.sections;
		const codex = moves!.choices[0]!;
		expect(codex.detail).toBe("The conversation moves with the agent.");
		expect(codex.pick).toBeUndefined();
		const moveTo = codex.page!();
		expect([moveTo.title, labels(moveTo)]).toEqual(["Move to Codex Plus", ["Default model"]]);

		// The model it runs is picked already, so picking it sends nothing.
		models!.choices[1]!.pick?.();
		models!.choices[0]!.pick?.();
		rows(moveTo)[0]!.pick?.();
		expect(picked).toEqual([
			["sonnet", undefined],
			["", "codex"],
		]);
	});

	it("marks a model picked for later, and offers what you can do about it", () => {
		const { view, agent: target } = controls();
		const waiting = {
			...target,
			activity: { state: "busy" as const },
			queued_switch: {
				model: "sonnet",
				model_label: "Sonnet",
				stops_turn: true,
				stage: { stage: "turn" as const },
			},
		};
		const picked: string[] = [];
		const asked: SwitchAsk[] = [];
		const page = modelSheet(
			view,
			waiting,
			(model) => picked.push(model),
			(ask) => asked.push(ask),
			cliActs()
		);
		const [first, models] = page.sections;
		expect(models!.choices.map(line)).toEqual(["Sonnet [After this turn]", "Opus, checked"]);
		// The model it runs now takes the other one back.
		models!.choices[1]!.pick?.();
		expect(picked).toEqual(["opus"]);

		expect(first!.title).toBe("Sonnet after this turn");
		expect(first!.choices.map((choice) => choice.label)).toEqual([
			"Switch now, then continue",
			"Switch now",
			"Don't switch",
		]);
		first!.choices[0]!.pick?.();
		expect(asked).toEqual([{ ask: "now", go_on: true }]);

		const pill = switchSheet(switchLook(view, waiting)!, (ask) => asked.push(ask));
		expect([pill.title, pill.sections[0]!.choices.length]).toEqual([
			"Sonnet after this turn",
			3,
		]);
	});

	it("shows the level picked for later on the effort slider", () => {
		const { view, agent: target } = atEffort(EFFORT_SINCE);
		const pick = effortPick(view, {
			...target,
			queued_switch: { effort: "low", stage: { stage: "turn" } },
		});
		expect(pick.current).toBe("low");
		expect(pick.message).toBe("Runs at High, then at Low after this turn.");
	});

	it("ends the model page with what the CLI needs, and nothing while it's current", () => {
		const tools = (over: Partial<ToolInfo>): Entity => ({
			entity: "device_tools",
			device: "dev-mac",
			tools: [
				{
					kind: { type: "agent", tool: "claude" },
					place: { type: "host" },
					path: "/usr/local/bin/claude",
					version: "2.1.352",
					latest: "2.1.358",
					owner: "user",
					method: "native",
					update: { type: "allowed" },
					state: { type: "idle" },
					...over,
				},
			],
		});
		const up = (protocol?: number): Entity => ({
			entity: "device_link",
			...link({ id: "mac", device: "dev-mac", ...(protocol && { protocol }) }),
		});
		const last = (
			over: Partial<ToolInfo>,
			acts = cliActs(),
			agent: Partial<Agent> = {},
			mac = up()
		) => {
			const { view, agent: target } = controls(agent, [mac, tools(over)]);
			return modelSheet(
				view,
				target,
				() => {},
				() => {},
				acts
			).sections.at(-1)!.choices;
		};

		const acts = cliActs();
		const [update] = last({}, acts);
		expect(update).toMatchObject({
			label: "Update Claude",
			detail: "Claude 2.1.358 is out and may bring new models.",
			disabled: false,
		});
		update!.pick?.();
		expect(acts.update).toHaveBeenCalledWith(expect.objectContaining({ latest: "2.1.358" }));
		expect(last({}, cliActs(false))[0]).toMatchObject({
			disabled: true,
			note: "Needs the switch",
		});

		const [how] = last({ update: { type: "manual", command: "brew upgrade" } }, acts);
		expect(how!.label).toBe("See how to update");
		how!.pick?.();
		expect(acts.open).toHaveBeenCalledWith("dev-mac");

		const old = { cli: { version: "2.1.341", newer: "2.1.358" } };
		const [restart] = last({ version: "2.1.358" }, acts, old);
		expect(restart).toMatchObject({
			label: "Restart CLI now",
			detail: "Its CLI runs 2.1.341. It moves to 2.1.358 once idle for 10 minutes.",
		});
		restart!.pick?.();
		expect(acts.restart).toHaveBeenCalledExactlyOnceWith(null);

		// While a turn runs, the restart waits for its end.
		const [later] = last(
			{ version: "2.1.358" },
			acts,
			{ ...old, activity: { state: "busy" } },
			up(QUEUED_SWITCH_SINCE)
		);
		expect(later!.label).toBe("Restart CLI after this turn");
		later!.pick?.();
		expect(acts.restart).toHaveBeenLastCalledWith({
			ask: "queue",
			change: { change: "restart", on: true },
		});

		// Current: the last group is the plans it can move to.
		expect(last({ version: "2.1.358" })[0]!.label).toBe("Codex Plus");
	});

	it("asks before Stop agent in the desktop's words, under a stop sign", () => {
		expect(stopQuestion("Fix the flaky test")).toEqual({
			title: 'Stop agent "Fix the flaky test"?',
			detail: "Ends its process. The conversation stays.",
			icon: "stop",
		});
	});

	it("says why a control failed as the desktop's header does", async () => {
		const done: ActionResult = { status: "ok", data: { status: "done" } };
		expect(await runControl("stop the agent", async () => done)).toBeNull();
		expect(
			await runControl("stop the agent", async () => ({
				status: "ok",
				data: { status: "refused", reason: "the agent isn't running" },
			}))
		).toBe("Couldn't stop the agent. The agent isn't running.");
		expect(
			await runControl("change the model", () => Promise.reject(new Error("Timed out")))
		).toBe("Couldn't change the model. Timed out");
	});
});

describe("the More page", () => {
	it("gives every choice one place on the page", () => {
		expect([...MORE_PLACES].sort()).toEqual(Object.keys(MORE_LABEL).sort());
		expect(new Set(MORE_PLACES).size).toBe(MORE_PLACES.length);
	});

	it("puts the everyday actions in tiles and the rest in groups, with what the agent runs", () => {
		const { view, agent: target } = controls();
		const ran: MoreChoice[] = [];
		const page = morePage(view, target, "Fix the flaky test", plainPicks(ran), NOW);
		expect(page.title).toBe("Fix the flaky test");
		expect(page.subtitle).toBe("Idle · Opus · devbox");
		expect(page.status).toBeDefined();
		expect(page.tiles!.map((c) => [c.label, c.icon])).toEqual([
			["Find", "find"],
			["Prompts", "prompts"],
			["Rename", "rename"],
			["Details", "details"],
		]);
		expect(page.sections.map((s) => s.choices.map((c) => c.label))).toEqual([
			["Permission", "Model"],
			["Changes", "Ports and processes", "Agent access"],
			["Link a pull request", "Copy and export", "Move to…"],
			["Stop agent", "Delete agent"],
		]);
		const row = (label: string) => rows(page).find((c) => c.label === label)!;
		expect(row("Permission").value).toBe("Ask first");
		expect(row("Model").value).toBe("Opus");
		expect(row("Copy and export").icon).toBe("share");
		expect(
			rows(page)
				.filter((c) => c.destructive)
				.map((c) => c.label)
		).toEqual(["Stop agent", "Delete agent"]);

		page.tiles![1]!.pick?.();
		row("Delete agent").pick?.();
		expect(ran).toEqual(["prompts", "delete"]);
	});

	it("opens a page in place where its pick is a page", () => {
		const { view, agent: target } = controls();
		const picks = plainPicks([]);
		const page = morePage(
			view,
			target,
			"Fix the flaky test",
			{ ...picks, copyOut: { page: () => copyOutSheet(target, () => {}) } },
			NOW
		);
		const copyOut = rows(page).find((c) => c.label === "Copy and export")!;
		expect(copyOut.pick).toBeUndefined();
		expect(copyOut.page?.().title).toBe("Copy and export");
	});

	it("says how many files changed once that's read", () => {
		const { view, agent: target } = controls();
		const changes = (files?: number) =>
			rows(morePage(view, target, "x", plainPicks([]), NOW, files)).find(
				(c) => c.label === "Changes"
			);
		expect(changes()?.value).toBeUndefined();
		expect(changes(1)?.value).toBe("1 file");
		expect(changes(2_000)?.value).toBe("2,000 files");
	});

	it("leaves out the groups an agent it watches has nothing in", () => {
		const { view, agent: target } = controls({
			control: "observed",
			permission: null,
			session: null,
			model: null,
		});
		const page = morePage(view, target, "Watched", plainPicks([]), NOW);
		expect(page.subtitle).toBe("Idle · devbox");
		expect(page.sections.map((s) => s.choices.map((c) => c.label))).toEqual([
			["Changes", "Ports and processes", "Agent access"],
			["Link a pull request", "Copy and export"],
		]);
	});

	it("links a merge request for an agent in a GitLab project", () => {
		const { view, agent: target } = controls({ workspace: "w-lab" }, [
			{ entity: "workspace", ...workspace({ id: "w-lab", project: "p-lab" }) },
			{ entity: "project", ...project("p-lab", "Lab"), repo: "git@gitlab.com:group/lab.git" },
		]);
		const page = morePage(view, target, "x", plainPicks([]), NOW);
		const labels = rows(page).map((c) => c.label);
		expect(labels).toContain("Link a merge request");
		expect(labels).not.toContain("Link a pull request");
	});

	it("shows the effort level beside Effort", () => {
		const { view, agent: target } = atEffort(EFFORT_SINCE);
		const page = morePage(view, target, "x", plainPicks([]), NOW);
		const effort = rows(page).find((c) => c.label === "Effort")!;
		expect(effort.value).toBe("High");
		expect(rows(page).find((c) => c.label === "Model")!.value).toBe("GPT Sol");
	});

	it("counts the sub-agents and the open ports, and shows the memory chip", () => {
		const sub = agent({ id: "sub", parent: held.id, control: "held" });
		const { view, agent: target } = controls({}, [
			{ entity: "agent", ...sub },
			port("p1", 5173),
			port("p2", 9229),
			port("p3", 8080, { gone_since: NOW - 1000 }),
		]);
		const page = morePage(view, target, "Lead", plainPicks([]), NOW);
		const row = (label: string) => rows(page).find((c) => c.label === label)!;
		expect(row("Sub-agents").count).toBe(1);
		expect(row("Ports and processes").value).toBe("2 ports");

		const one = controls({}, [port("p1", 5173)]);
		const single = morePage(one.view, one.agent, "Lead", plainPicks([]), NOW);
		expect(rows(single).find((c) => c.label === "Ports and processes")!.value).toBe("1 port");
		const none = morePage(controls().view, held, "Lead", plainPicks([]), NOW);
		expect(rows(none).find((c) => c.label === "Ports and processes")!.value).toBeUndefined();

		const GB = 1024 * 1024 * 1024;
		const busy = { ...held, usage: { memory: 2 * GB, cli: GB, cpu: 5 } };
		const measured = applySnapshot({
			seq: 1,
			entities: entities({
				agents: [busy],
				workspaces: [workspace({ id: "w1" })],
				links: [link({ id: "local", device: "dev-mac", protocol: AGENT_LIMITS_SINCE })],
			}),
		});
		const usage = rows(morePage(measured, busy, "Lead", plainPicks([]), NOW)).find(
			(c) => c.label === "Memory and CPU"
		)!;
		expect(usage.value).toBe(chipLook(busy.usage)!.text);
	});
});

describe("the rename dialog", () => {
	it("opens on the agent's name and saves what you typed", async () => {
		const { calls, renames, current, dialog } = setup();
		dialog.open(current());
		expect(dialog.store.getState()).toMatchObject({
			agent: current(),
			draft: "Fix the flaky test",
		});

		dialog.edit("  Flaky test ");
		const saved = dialog.save();
		expect(dialog.store.getState().agent).toBeNull();
		expect(shownTitle(renames.store.getState(), current())).toBe("Flaky test");
		expect(await saved).toBeNull();
		expect(calls).toEqual([["a", "Flaky test"]]);
	});

	it("closes on Cancel with nothing sent", async () => {
		const { calls, current, dialog } = setup();
		dialog.open(current());
		dialog.edit("Something else");
		dialog.cancel();
		expect(dialog.store.getState().agent).toBeNull();
		expect(await dialog.save()).toBeNull();
		expect(calls).toEqual([]);
	});

	it("says why maxd refused, with the old name back", async () => {
		const { renames, current, dialog } = setup({
			status: "ok",
			data: { status: "refused", reason: "couldn't store the name" },
		});
		dialog.open(current());
		dialog.edit("Flaky test");
		expect(await dialog.save()).toBe(
			"Couldn't rename Fix the flaky test. Couldn't store the name."
		);
		expect(shownTitle(renames.store.getState(), current())).toBe("Fix the flaky test");
	});
});

describe("commandOffers", () => {
	it("lets `/` open the pages More offers for the agent, and New agent always", () => {
		const { view, agent: target } = controls();
		expect(commandOffers(view, target)).toEqual({
			model: true,
			effort: false,
			permission: true,
			newAgent: true,
		});
		const now = atEffort(EFFORT_SINCE);
		expect(commandOffers(now.view, now.agent).effort).toBe(true);
		const watched = controls({ control: "observed", permission: null, session: null });
		expect(commandOffers(watched.view, watched.agent)).toMatchObject({
			model: false,
			permission: false,
		});
	});
});
