// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type {
	Account,
	Activity,
	Agent,
	AttentionEvent,
	DeviceTools,
	Entity,
	Plan,
	Task,
	ToolInfo,
} from "../bindings";
import { parseViewLink, VIEWS } from "../guide/view-link";
import { account, agent, attention, device, entities, link, NOW, workspace } from "../test/build";
import { applySnapshot, type ViewState } from "../view/replica";

import { TOUR_PREFS } from "./prefs";
import {
	beginTour,
	currentStep,
	factsOf,
	follow,
	goBack,
	goTo,
	lookOf,
	placeOf,
	tourBlocked,
	type TourWorld,
} from "./run";
import type { TourMark } from "./marks";
import { isSampleFolder, sampleChoices, sampleTasks, smallModel } from "./sample";
import { canStart, neverStarted, setupRows } from "./setup";
import { TOUR_IDS } from "./tour";
import { tourOf } from "./tours";

const SAMPLE = { path: "/Users/someone/maxhq-sample", git: true };

const cli = (tool: "claude" | "codex" | "cursor", over: Partial<ToolInfo> = {}): ToolInfo => ({
	kind: { type: "agent", tool },
	place: { type: "host" },
	path: `/usr/local/bin/${tool}`,
	version: "1.0.0",
	latest: null,
	owner: "user",
	method: "native",
	update: { type: "never" },
	state: { type: "idle" },
	...over,
});

const tools = (...list: ToolInfo[]): Entity => ({
	entity: "device_tools",
	...({ device: "dev-mac", tools: list } satisfies DeviceTools),
});

const SIGNED_OUT = { usage: null, usage_failure: { at: NOW, reason: "logged out" } };

const viewOf = ({
	agents = [],
	accounts = [account({ id: "a1" })],
	clis = [cli("claude")],
	waits = false,
	asks = {},
	said = null,
	plan = null,
	tasks = [],
}: {
	agents?: Agent[];
	accounts?: Account[];
	clis?: ToolInfo[];
	waits?: boolean;
	/** What the agent that waits asks. */
	asks?: Partial<AttentionEvent>;
	/** The dispatcher's agent, once it said something. */
	said?: Agent | null;
	plan?: Plan | null;
	tasks?: Task[];
} = {}): ViewState =>
	applySnapshot({
		seq: 1,
		entities: [
			...entities({
				agents: said ? [...agents, said] : agents,
				accounts,
				devices: [device({ id: "dev-mac", os: "macos" })],
				links: [link({ id: "mac", device: "dev-mac", route: { type: "local" } })],
				workspaces: [
					workspace({ id: "w1", location: { type: "folder", path: SAMPLE.path } }),
				],
				attention: waits ? [attention({ id: "att", agent: "sample", ...asks })] : [],
			}),
			tools(...clis),
			{
				entity: "dispatcher",
				device: "dev-mac",
				workspace: "w-dispatcher",
				agent: said?.id ?? null,
				plan,
			},
			{
				entity: "device_tasks",
				device: "dev-mac",
				tasks,
				address: { kind: "local" },
				port: null,
				funnel: { state: "off" },
				problems: [],
			},
		],
	});

const sampleAgent = (activity: Activity): Agent =>
	agent({ id: "sample", control: "held", account: "a1", activity });

const world = (over: Partial<TourWorld> & { on?: readonly TourMark[] } = {}): TourWorld => {
	const { on = [], ...rest } = over;
	return {
		view: viewOf(),
		now: NOW,
		shows: (mark) => on.includes(mark),
		device: "dev-mac",
		chosen: null,
		sample: null,
		box: "empty",
		...rest,
	};
};

const ASKS: Activity = { state: "needs_input", attention: "att" };

describe("the CLIs on the first screen", () => {
	it("tells ready, signed out and missing ones apart", () => {
		const view = viewOf({
			accounts: [
				account({ id: "a1" }),
				account({ id: "a2", vendor: "codex", email: null, plan: null, ...SIGNED_OUT }),
			],
			clis: [cli("claude"), cli("codex")],
		});
		expect(setupRows(view, "dev-mac").map((row) => [row.vendor, row.state])).toEqual([
			["claude", "ready"],
			["codex", "signed_out"],
			["cursor", "not_installed"],
		]);
		expect(canStart(view, "dev-mac")).toBe(true);
	});

	it("doesn't take Claude's own folder for a CLI that's there", () => {
		const view = viewOf({
			accounts: [
				account({
					id: "a1",
					email: null,
					plan: null,
					usage_failure: { at: NOW, reason: "claude not found" },
				}),
			],
			clis: [],
		});
		expect(canStart(view, "dev-mac")).toBe(false);
	});

	it("says how far an install is, and why one failed", () => {
		const missing = { path: null, version: null };
		const view = viewOf({
			accounts: [],
			clis: [
				cli("claude", {
					...missing,
					state: { type: "running", message: "Fetching the installer" },
				}),
				cli("codex", { ...missing, state: { type: "failed", reason: "No room on disk" } }),
			],
		});
		const [claude, codex] = setupRows(view, "dev-mac");
		expect(claude).toMatchObject({ state: "installing", detail: "Fetching the installer" });
		expect(codex).toMatchObject({
			state: "not_installed",
			detail: "No room on disk",
			failed: true,
		});
	});

	it("counts sessions from a terminal as nothing started", () => {
		expect(neverStarted(viewOf({ agents: [agent({ id: "seen" })] }))).toBe(true);
		expect(neverStarted(viewOf({ agents: [sampleAgent({ state: "idle" })] }))).toBe(false);
	});
});

describe("the sample project's agent", () => {
	it("knows the folders the tour makes by their names", () => {
		for (const path of ["/Users/me/maxhq-sample", "C:\\Users\\me\\maxhq-sample-3"])
			expect(isSampleFolder(path), path).toBe(true);
		for (const path of ["/Users/me/maxhq-samples", "/Users/me/maxhq-sample/src", ""])
			expect(isSampleFolder(path), path).toBe(false);
	});

	const model = (id: string, over = {}) => ({ id, label: id, default: false, ...over });

	it("runs on a small model where the login lists one", () => {
		expect(smallModel("claude", [model("opus"), model("haiku")])?.id).toBe("haiku");
		expect(smallModel("codex", [model("gpt-5.6"), model("gpt-5.6-mini")])?.id).toBe(
			"gpt-5.6-mini"
		);
		expect(smallModel("claude", [model("opus")])).toBeNull();
		expect(smallModel("claude", [])).toBeNull();
	});

	it("asks first, at a low level, in the sample's folder", () => {
		const view = viewOf({
			accounts: [
				account({
					id: "a1",
					models: [
						model("opus", { default: true }),
						model("haiku", { efforts: ["low", "high"] }),
					],
				}),
			],
		});
		expect(sampleChoices(view, "dev-mac", SAMPLE.path)).toMatchObject({
			place: "folder",
			path: SAMPLE.path,
			account: "a1",
			model: "haiku",
			effort: "low",
			mode: "ask",
		});
	});

	it("takes a login with usage left, and the CLI's default model when none is listed", () => {
		const used = {
			checked_at: NOW,
			source: "claude_cache" as const,
			windows: [
				{ scope: null, window_minutes: 300, used_percent: 100, resets_at: NOW + 1000 },
			],
		};
		const view = viewOf({
			accounts: [account({ id: "a1", usage: used }), account({ id: "a2", vendor: "codex" })],
			clis: [cli("claude"), cli("codex")],
		});
		expect(sampleChoices(view, "dev-mac", SAMPLE.path)).toMatchObject({
			account: "a2",
			model: null,
			effort: null,
		});
	});
});

describe("the first tour", () => {
	const at = (now: TourWorld, run = beginTour("first", now)) => currentStep(follow(run, now))?.id;

	it("waits for an agent CLI first, only when none is ready", () => {
		const none = world({ view: viewOf({ accounts: [], clis: [] }) });
		const run = beginTour("first", none);
		expect(run.steps.slice(0, 6)).toEqual([
			"ready",
			"project",
			"open",
			"task",
			"answer",
			"changes",
		]);
		expect(placeOf(run)).toEqual({ at: 0, of: 6 });
		expect(at(none, run)).toBe("ready");
		expect(at(world(), run)).toBe("project");
		expect(beginTour("first", world()).steps).not.toContain("ready");
	});

	it("goes on by what you did, step by step", () => {
		const run = beginTour("first", world());
		expect(at(world(), run)).toBe("project");
		expect(at(world({ sample: SAMPLE }), run)).toBe("open");
		expect(at(world({ sample: SAMPLE, on: ["start-agent"] }), run)).toBe("task");

		const busy = world({
			sample: SAMPLE,
			view: viewOf({ agents: [sampleAgent({ state: "busy" })] }),
		});
		const working = follow(run, busy);
		expect(currentStep(working)?.id).toBe("answer");
		expect(lookOf(working, busy)).toMatchObject({ waits: true });
		expect(lookOf(working, busy).mark).toBeUndefined();

		const waits = world({
			sample: SAMPLE,
			view: viewOf({ agents: [sampleAgent(ASKS)], waits: true }),
		});
		const asked = follow(working, waits);
		expect(lookOf(asked, waits).mark).toBe("answer");

		const done = world({
			sample: SAMPLE,
			view: viewOf({ agents: [sampleAgent({ state: "done_unread" })] }),
			on: ["changes"],
		});
		const ended = follow(asked, done);
		expect(currentStep(ended)?.id).toBe("changes");
		expect(lookOf(ended, done).mark).toBe("changes");

		const open = { ...done, shows: () => true };
		// Then whether you want the second chapter.
		const quick = follow(ended, open);
		expect(currentStep(quick)?.id).toBe("quick");
		expect(placeOf(quick)).toEqual({ at: 0, of: 0 });
		expect(lookOf(quick, open).buttons?.map(({ act }) => act)).toEqual(["finish", "next"]);
		const over = goTo(quick, quick.steps.length, open);
		expect(currentStep(over)).toBeNull();
		expect(lookOf(over, open).buttons?.map(({ act }) => act)).toEqual([
			"keep-sample",
			"remove-sample",
		]);
	});

	it("names an approval's buttons by the words on them, and doesn't take a question for one", () => {
		const says = (asks: Partial<AttentionEvent>) => {
			const now = world({
				sample: SAMPLE,
				view: viewOf({ agents: [sampleAgent(ASKS)], waits: true, asks }),
			});
			const { say, note } = lookOf(follow(beginTour("first", now), now), now);
			return `${say} ${note ?? ""}`;
		};
		const options = [
			{ id: "always", label: "Always" },
			{ id: "yes", label: "Approve" },
			{ id: "no", label: "Decline" },
		];
		const approval = says({ kind: "permission", options });
		expect(approval).toContain("press Approve.");
		expect(approval).toContain("Decline is fine too.");
		expect(says({ kind: "question", options: [] })).toContain("Pick an answer");
	});

	it("goes on where it was with a sample project from before", () => {
		const back = world({
			sample: SAMPLE,
			view: viewOf({ agents: [sampleAgent(ASKS)], waits: true }),
		});
		const run = follow(beginTour("first", back), back);
		expect(run.steps).not.toContain("project");
		expect(currentStep(run)?.id).toBe("answer");
	});

	const inAnswer = (activity: Activity, over: Parameters<typeof viewOf>[0] = {}) => {
		// It began while its login still worked.
		const begun = beginTour("first", world({ sample: SAMPLE }));
		const now = world({
			sample: SAMPLE,
			view: viewOf({ agents: [sampleAgent(activity)], ...over }),
		});
		const run = follow(begun, now);
		expect(currentStep(run)?.id).toBe("answer");
		return { now, run, acts: lookOf(run, now).buttons?.map(({ act }) => act) };
	};

	it("has a way on when the agent finishes without asking", () => {
		const { now, run, acts } = inAnswer({ state: "done_unread" });
		expect(acts).toEqual(["next"]);
		expect(currentStep(goTo(run, run.at + 1, now))?.id).toBe("changes");
	});

	it("has a way on when the agent fails, is stopped, at its limit or signed out", () => {
		for (const activity of [
			{ state: "error", reason: "exited with status 1" },
			{ state: "paused", reason: "by_you" },
			{ state: "not_accessible" },
		] satisfies Activity[])
			expect(inAnswer(activity).acts, activity.state).toEqual(["finish", "try-again"]);
		expect(inAnswer({ state: "waiting_for_limit_reset", resets_at: null }).acts).toEqual([
			"finish",
		]);
		expect(
			inAnswer(
				{ state: "error", reason: "exited" },
				{ accounts: [account({ id: "a1", ...SIGNED_OUT })] }
			).acts
		).toEqual(["finish", "try-again", "sign-in"]);
	});

	it("can go on while the agent still works", () => {
		expect(inAnswer({ state: "busy" }).acts).toEqual(["finish"]);
	});

	it("says it changed nothing, or that changes need git, once it had time to look", () => {
		const ended = (git: boolean, later: number) => {
			const now = world({
				sample: { ...SAMPLE, git },
				view: viewOf({ agents: [sampleAgent({ state: "idle" })] }),
			});
			const begun = follow(beginTour("first", now), now);
			const run = goTo(begun, begun.at + 1, now);
			return lookOf(run, { ...now, now: NOW + later });
		};
		expect(ended(true, 0)).toMatchObject({ waits: true });
		expect(ended(true, 10_000).title).toBe("It changed nothing");
		expect(ended(false, 0).say).toContain("needs git");
	});

	it("stays on a step you went back to until you press Next", () => {
		const now = world({ sample: SAMPLE, on: ["start-agent"] });
		const run = follow(beginTour("first", now), now);
		expect(currentStep(run)?.id).toBe("task");
		const back = follow(goBack(run, now), now);
		expect(currentStep(back)?.id).toBe("open");
		expect(lookOf(back, now).buttons?.map(({ act }) => act)).toContain("next");
		expect(currentStep(follow(goTo(back, back.at + 1, now), now))?.id).toBe("task");
	});
});

describe("the dispatcher's chapter", () => {
	const done = sampleAgent({ state: "idle" });
	const before = world({ sample: SAMPLE, view: viewOf({ agents: [done] }) });
	const begun = beginTour("first", before);
	const at = (step: string) => goTo(begun, begun.steps.indexOf(step), before);
	const dispatcher = (activity: Activity) =>
		agent({ id: "d", control: "held", activity, last_activity_at: NOW });
	const look = (step: string, over: Parameters<typeof world>[0]) => {
		const now = world({ sample: SAMPLE, ...over });
		return lookOf(follow(at(step), now), now);
	};
	const says = (step: string, parts: Parameters<typeof viewOf>[0]) =>
		look(step, { view: viewOf({ agents: [done], ...parts }) });

	const check: Task = {
		id: "t1",
		name: "Check the page",
		prompt: "Check it",
		trigger: {
			type: "at",
			days: ["monday"],
			time: { hour: 9, minute: 0 },
			zone: "Europe/Amsterdam",
		},
		target: { type: "agent", device: "dev-mac", agent: "sample" },
		enabled: true,
		permission: "perm",
		made_by: { type: "user" },
		next_run: null,
		last_run: null,
	};

	it("counts its own three steps", () => {
		expect(["ask", "tell", "schedule"].map((step) => placeOf(at(step)))).toEqual([
			{ at: 0, of: 3 },
			{ at: 1, of: 3 },
			{ at: 2, of: 3 },
		]);
	});

	it("fills in a request that names the sample project", () => {
		for (const step of ["ask", "tell", "schedule"]) {
			const run = at(step);
			const filled = currentStep(run)?.fill?.(factsOf(run, before));
			expect(filled?.text, step).toContain("maxhq-sample");
		}
	});

	it("is left out where nothing can run the dispatcher", () => {
		const cursor = world({
			sample: SAMPLE,
			view: viewOf({
				agents: [done],
				accounts: [account({ id: "a1", vendor: "cursor" })],
				clis: [cli("cursor")],
			}),
		});
		const run = follow(goTo(begun, begun.steps.indexOf("quick"), cursor), cursor);
		expect(currentStep(run)).toBeNull();
	});

	it("follows a question from the box to its answer, and waits for Next", () => {
		expect(look("ask", { view: before.view, box: "draft" })).toMatchObject({
			mark: "dispatcher",
			title: "Ask it something",
		});
		expect(look("ask", { view: before.view, box: "sending" })).toMatchObject({ waits: true });
		expect(says("ask", { said: dispatcher({ state: "busy" }) })).toMatchObject({ waits: true });
		const answered = says("ask", { said: dispatcher({ state: "idle" }) });
		expect(answered.title).toBe("That's a small chat");
		expect(answered.buttons).toEqual([{ act: "next", label: "Next", main: true }]);
	});

	it("has Next whatever the dispatcher does", () => {
		const plan: Plan = { id: 7, items: [] };
		const ways: Parameters<typeof viewOf>[0][] = [
			{ said: dispatcher({ state: "idle" }), plan },
			{ said: dispatcher({ state: "needs_input", attention: "q" }) },
			{ said: dispatcher({ state: "waiting_for_limit_reset", resets_at: null }) },
			{ said: dispatcher({ state: "error", reason: "exited" }) },
			{ said: dispatcher({ state: "idle" }) },
		];
		for (const step of ["ask", "tell", "schedule"]) {
			const titles = ways.map((way) => {
				const shown = says(step, way);
				expect(
					shown.buttons?.map(({ act }) => act),
					`${step}: ${shown.title}`
				).toContain("next");
				return shown.title;
			});
			expect(new Set(titles).size, step).toBe(ways.length);
		}
		expect(says("tell", ways[0])).toMatchObject({ mark: "plan", press: "confirm" });
	});

	it("tells that your agent got the message, and lights its question up", () => {
		const works = { ...done, activity: { state: "busy" as const }, last_activity_at: NOW };
		expect(says("tell", { agents: [works], said: dispatcher({ state: "idle" }) }).title).toBe(
			"Your agent has it"
		);
		const now = world({
			sample: SAMPLE,
			on: ["answer"],
			view: viewOf({
				agents: [{ ...works, activity: ASKS }],
				waits: true,
				said: dispatcher({ state: "idle" }),
			}),
		});
		expect(lookOf(follow(at("tell"), now), now)).toMatchObject({ mark: "answer" });
	});

	it("names the task it made and when it runs, and says it goes at the end", () => {
		const view = { said: dispatcher({ state: "idle" }), tasks: [check] };
		expect(says("schedule", view).say).toContain("Check the page, Mon at 09:00");
		const now = world({ sample: SAMPLE, view: viewOf({ agents: [done], ...view }) });
		const end = lookOf(goTo(begun, begun.steps.length, now), now);
		expect(end.note).toContain("scheduled task");
	});

	it("counts only the tasks that run in the sample project as its own", () => {
		const other = { ...check, id: "t2", target: { ...check.target, agent: "else" } } as Task;
		const { view } = world({ view: viewOf({ agents: [done], tasks: [check, other] }) });
		expect(sampleTasks(view, "dev-mac", SAMPLE.path).map(({ id }) => id)).toEqual(["t1"]);
	});
});

describe("every tour", () => {
	it("has two steps or more, a last card, and a link the app opens", () => {
		for (const id of TOUR_IDS) {
			const tour = tourOf(id);
			expect(tour.steps.length, id).toBeGreaterThan(1);
			expect(tour.end, id).not.toBe("");
			const view = VIEWS.find((entry) => entry.id === `view/tour-${id}`);
			expect(parseViewLink(view?.link ?? ""), id).toEqual({ kind: "tour", tour: id });
		}
		expect(parseViewLink("maxhq://tour/nothing")).toBeNull();
	});

	it("says why there's nothing to show an approval on", () => {
		expect(tourBlocked("answer", world())).toContain("No agent waits");
		const view = viewOf({ agents: [sampleAgent(ASKS)], waits: true });
		expect(tourBlocked("answer", world({ view }))).toBeNull();
	});

	it("shows the model of an agent that waits, whose message box is folded", () => {
		const looking = (activity: Activity) =>
			world({ view: viewOf({ agents: [sampleAgent(activity)] }), chosen: "sample" });
		expect(tourBlocked("model", looking(ASKS))).toBeNull();
		expect(tourBlocked("model", looking({ state: "busy" }))).toContain("Open an agent");
	});
});

describe("what the app remembers of the tours", () => {
	it("takes its defaults for anything that makes no sense", () => {
		const defaults = { offers: true, told: false, finished: [], sample: null };
		expect(TOUR_PREFS.read(null)).toEqual(defaults);
		expect(TOUR_PREFS.read("null")).toEqual(defaults);
		expect(
			TOUR_PREFS.read('{"finished":["first","gone"],"sample":{"path":4},"told":1}')
		).toEqual({ ...defaults, finished: ["first"] });
	});

	it("reads back what it wrote", () => {
		const kept = {
			offers: false,
			told: true,
			finished: ["first" as const],
			sample: SAMPLE,
		};
		expect(TOUR_PREFS.read(TOUR_PREFS.write(kept))).toEqual(kept);
	});
});
