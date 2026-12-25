// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import type { ActionResult } from "../data/source";
import {
	type Agent,
	type AgentNotify,
	type Entity,
	type NotifyLevel,
	QUIET_AGENTS_SINCE,
} from "../bindings";
import { agent, attention, entities, link, NOW, project, workspace } from "../test/build";
import { type BadgeReason, badgeItems, BADGE_REASONS } from "../view/badge";
import { DEFAULT_INBOX } from "../view/inbox";
import { applySnapshot, type ViewState } from "../view/replica";

import {
	notifyMenu,
	NOTIFY_LEVELS,
	pickProjectNotify,
	projectNotify,
	quietMark,
	sameNotify,
} from "./quiet";

const origin: Agent["origin"] = {
	permission: "perm-1",
	by: { kind: "agent", agent: "tester" },
	device: "dev-mac",
	level: 1,
	wake: true,
};

const settled = (level: NotifyLevel, by: AgentNotify["by"]): Pick<Agent, "notify"> => ({
	notify: { level, by },
});

const viewOf = (
	agents: Agent[],
	{ protocol = QUIET_AGENTS_SINCE, more = [] }: { protocol?: number; more?: Entity[] } = {}
): ViewState =>
	applySnapshot({
		seq: 1,
		entities: [
			...entities({
				links: [
					link({ id: "mac", protocol }),
					link({ id: "old", protocol: QUIET_AGENTS_SINCE - 1 }),
				],
				projects: [project("p1", "notes-app"), project("p2", "old-app")],
				workspaces: [
					workspace({ id: "w1", project: "p1" }),
					workspace({ id: "w2", project: "p1", device: "dev-old" }),
					workspace({ id: "w3", project: "p2", device: "dev-old" }),
				],
				attention: [
					attention({ id: "e-ask", agent: "waiting" }),
					attention({ id: "e-err", agent: "failed", kind: "error" }),
				],
				agents: [agent({ id: "tester", title: "Release checklist" }), ...agents],
			}),
			...more,
		],
	});

/** One agent for each reason to count. */
const wanting = (over: Partial<Agent>): Agent[] => [
	agent({ id: "waiting", activity: { state: "needs_input", attention: "e-ask" }, ...over }),
	agent({ id: "finished", activity: { state: "done_unread" }, ...over }),
	agent({
		id: "update",
		activity: { state: "busy" },
		update: { message: "Halfway", at: NOW },
		...over,
	}),
	agent({ id: "failed", activity: { state: "error", reason: "exit 1" }, ...over }),
];

describe("what counts of a quiet agent", () => {
	it("follows the same rules as its notifications, at every level", () => {
		const table: Record<NotifyLevel, BadgeReason[]> = {
			everything: ["waiting", "finished", "update", "failed"],
			needs_you: ["waiting", "failed"],
			nothing: ["waiting"],
		};
		for (const level of NOTIFY_LEVELS) {
			const view = viewOf(wanting(settled(level, "starter")));
			const counted = badgeItems(view, NOW, BADGE_REASONS).map((item) => item.reason);
			expect(new Set(counted), level).toEqual(new Set(table[level]));
		}
	});

	it("takes your pick at once, and counts everything from a maxd without one", () => {
		const picked = wanting({
			...settled("nothing", "starter"),
			inbox: { ...DEFAULT_INBOX, notify: "everything" },
		});
		expect(badgeItems(viewOf(picked), NOW, BADGE_REASONS)).toHaveLength(4);
		expect(badgeItems(viewOf(wanting({})), NOW, BADGE_REASONS)).toHaveLength(4);
	});
});

describe("the quiet mark", () => {
	const mark = (over: Partial<Agent>) => {
		const one = agent({ id: "a", ...over });
		return quietMark(viewOf([one]), one)?.text ?? null;
	};

	it("says who started a quiet agent", () => {
		expect(mark({ origin, ...settled("nothing", "starter") })).toBe(
			"Quiet, started by Release checklist"
		);
		expect(mark(settled("nothing", "program"))).toBe(
			"Quiet, as the program that started it asked"
		);
		expect(mark({ origin, ...settled("needs_you", "unheard") })).toBe(
			"Quiet, but the agent that started it can't hear it, so its prompts come to you"
		);
	});

	it("shows for your own pick, and not once you turned the agent on", () => {
		const own = (notify: NotifyLevel) => ({ inbox: { ...DEFAULT_INBOX, notify } });
		expect(mark(own("nothing"))).toBe("Quiet");
		expect(mark(own("needs_you"))).toBe("Notifies you only when it needs you");
		expect(mark({ origin, ...settled("nothing", "starter"), ...own("everything") })).toBeNull();
	});

	it("leaves out agents that only follow a setting, and sub-agents", () => {
		expect(mark(settled("needs_you", "elsewhere"))).toBeNull();
		expect(mark(settled("nothing", "project"))).toBeNull();
		expect(mark(settled("nothing", "ignored"))).toBeNull();
		expect(mark({ parent: "tester", ...settled("nothing", "starter") })).toBeNull();
		expect(mark({})).toBeNull();
	});
});

describe("the choices", () => {
	it("say what the default comes to, for one agent you picked nothing for", () => {
		const one = agent({ id: "a", origin, ...settled("nothing", "starter") });
		const menu = notifyMenu(viewOf([one]), [one]);
		expect(menu?.picked).toBeNull();
		expect(menu?.now).toBe("Nothing");
		expect(menu?.choices.map(({ level }) => level)).toEqual([null, ...NOTIFY_LEVELS]);
		expect(menu?.choices[0]?.detail).toBe(
			"Nothing, as Release checklist asked when it started this agent"
		);
		const plain = agent({ id: "b" });
		expect(notifyMenu(viewOf([plain]), [plain])?.choices[0]?.detail).toBe(
			"Everything, as its project and device are set"
		);
	});

	it("are mixed for agents that differ", () => {
		const loud = agent({ id: "a" });
		const quiet = agent({
			id: "b",
			inbox: { ...DEFAULT_INBOX, notify: "nothing" },
			...settled("nothing", "you"),
		});
		const menu = notifyMenu(viewOf([loud, quiet]), [loud, quiet]);
		expect(menu?.picked).toBe("mixed");
		expect(menu?.now).toBe("Mixed");
		expect(menu?.agents).toEqual(["a", "b"]);
	});

	it("aren't there on a device whose maxd is too old", () => {
		const one = agent({ id: "a" });
		expect(notifyMenu(viewOf([one], { protocol: QUIET_AGENTS_SINCE - 1 }), [one])).toBeNull();
		expect(notifyMenu(viewOf([]), [])).toBeNull();
	});
});

describe("a project's choice", () => {
	it("goes to each device that has it and takes one", async () => {
		const view = viewOf([]);
		const notify = projectNotify(view, "p1");
		expect(notify?.devices).toEqual(["dev-mac"]);
		expect(notify?.picked).toBeNull();
		expect(projectNotify(view, "p2")).toBeNull();

		const done: ActionResult = { status: "ok", data: { status: "done" } };
		const setProjectNotify = vi.fn(async () => done);
		const devices = ["dev-mac", "dev-nl"];
		expect(await pickProjectNotify({ setProjectNotify }, "p1", devices, "nothing")).toBeNull();
		expect(setProjectNotify.mock.calls).toEqual([
			["dev-mac", "p1", "nothing"],
			["dev-nl", "p1", "nothing"],
		]);
	});
});

it("tells a device's settings apart, with the defaults filled in", () => {
	expect(sameNotify(undefined, { agents: "everything" })).toBe(true);
	expect(sameNotify(undefined, { elsewhere: "nothing" })).toBe(false);
	expect(sameNotify({ quiet_agents: false }, {})).toBe(false);
});
