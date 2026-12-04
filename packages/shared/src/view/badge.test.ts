// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";

import type { Agent, Inbox } from "../bindings";
import { agent, attention, entities, MIN, NOW, project, workspace } from "../test/build";

import {
	BADGE_RECHECK_MS,
	badgeCount,
	type BadgePrefs,
	DEFAULT_BADGE_PREFS,
	readBadgePrefs,
	switchReason,
	watchBadge,
	writeBadgePrefs,
} from "./badge";
import { DEFAULT_INBOX } from "./inbox";
import { applySnapshot, type ViewState } from "./replica";
import { createViewStore } from "./store";

const inbox = (over: Partial<Inbox>): Inbox => ({ ...DEFAULT_INBOX, ...over });

const viewOf = (agents: Agent[], hidden: string[] = []): ViewState =>
	applySnapshot({
		seq: 1,
		entities: [
			...entities({
				projects: [project("p1", "notes-app"), project("p2", "hidden-app")],
				workspaces: [
					workspace({ id: "w1", project: "p1" }),
					workspace({ id: "w2", project: "p2" }),
				],
				attention: [
					attention({ id: "e-ask", agent: "ask" }),
					attention({ id: "e-q", agent: "question", kind: "question" }),
					attention({ id: "e-err", agent: "prompt-err", kind: "error" }),
				],
				agents,
			}),
			{ entity: "hidden_projects" as const, device: "dev-mac", projects: hidden },
		],
	});

const ask = agent({ id: "ask", activity: { state: "needs_input", attention: "e-ask" } });
const question = agent({
	id: "question",
	activity: { state: "needs_input", attention: "e-q" },
});
const done = agent({ id: "done", activity: { state: "done_unread" } });
const crashed = agent({ id: "crashed", activity: { state: "error", reason: "exit 1" } });
const promptError = agent({
	id: "prompt-err",
	activity: { state: "needs_input", attention: "e-err" },
});
const idle = agent({ id: "idle" });
const busy = agent({ id: "busy", activity: { state: "busy" } });

const only = (...counts: BadgePrefs["counts"]): BadgePrefs => ({ show: true, counts });

describe("the badge count", () => {
	const view = viewOf([ask, question, done, crashed, promptError, idle, busy]);

	it("counts every agent that needs you once, by default", () => {
		expect(badgeCount(view, NOW, DEFAULT_BADGE_PREFS)).toBe(5);
	});

	it("counts only the reasons that are on", () => {
		expect(badgeCount(view, NOW, only("waiting"))).toBe(2);
		expect(badgeCount(view, NOW, only("finished"))).toBe(1);
		// A crash and a prompt that is an error both count as failed.
		expect(badgeCount(view, NOW, only("failed"))).toBe(2);
		expect(badgeCount(view, NOW, only())).toBe(0);
	});

	it("counts an update until you open it, and never an agent waiting on its own work", () => {
		const update = { message: "iOS passes", at: NOW - MIN };
		const posted = agent({ id: "posted", activity: { state: "busy" }, update });
		const waiting = agent({
			id: "waiting",
			activity: { state: "waiting", on: { kind: "agents", count: 2 } },
		});
		const view = viewOf([posted, waiting, busy]);
		expect(badgeCount(view, NOW, DEFAULT_BADGE_PREFS)).toBe(1);
		expect(badgeCount(view, NOW, only("update"))).toBe(1);
		expect(badgeCount(view, NOW, only("waiting", "finished", "failed"))).toBe(0);
		// Clearing from the bell before the update leaves it counting.
		const cleared = viewOf([{ ...posted, inbox: inbox({ cleared: NOW - 2 * MIN }) }]);
		expect(badgeCount(cleared, NOW, DEFAULT_BADGE_PREFS)).toBe(1);
		// Opening the agent takes the update away.
		expect(badgeCount(viewOf([{ ...posted, update: null }]), NOW, DEFAULT_BADGE_PREFS)).toBe(0);
	});

	it("shows nothing while the badge is off", () => {
		expect(badgeCount(view, NOW, { ...DEFAULT_BADGE_PREFS, show: false })).toBe(0);
	});

	it("leaves out settled, snoozed and sub-agents", () => {
		const view = viewOf([
			{ ...done, inbox: inbox({ settled: { at: NOW - MIN, by: "you" } }) },
			{ ...crashed, inbox: inbox({ snoozed_until: NOW + 10 * MIN, snoozed_at: NOW }) },
			{ ...ask, parent: "lead" },
			// A snooze that ran out has ended, even before maxd clears it.
			{ ...question, inbox: inbox({ snoozed_until: NOW - MIN, snoozed_at: NOW - 9 * MIN }) },
		]);
		expect(badgeCount(view, NOW, DEFAULT_BADGE_PREFS)).toBe(1);
	});

	it("leaves out what you cleared from the bell, until something new begins", () => {
		const failedAt = NOW - 10 * MIN;
		const failed = { ...crashed, last_activity_at: failedAt };
		const cleared = viewOf([
			// The prompt was asked 2 minutes ago, and cleared since.
			{ ...ask, inbox: inbox({ cleared: NOW - MIN }) },
			{ ...failed, inbox: inbox({ cleared: failedAt }) },
			{ ...promptError, inbox: inbox({ cleared: NOW - MIN }) },
			done,
		]);
		expect(badgeCount(cleared, NOW, DEFAULT_BADGE_PREFS)).toBe(1);
		const again = viewOf([
			// A clear from before the prompt was asked leaves it counting.
			{ ...ask, inbox: inbox({ cleared: NOW - 3 * MIN }) },
			// It failed again after the clear.
			{ ...failed, last_activity_at: failedAt + 1, inbox: inbox({ cleared: failedAt }) },
		]);
		expect(badgeCount(again, NOW, DEFAULT_BADGE_PREFS)).toBe(2);
	});

	it("leaves out agents in hidden projects", () => {
		const view = viewOf([done, { ...crashed, workspace: "w2" }], ["p2"]);
		expect(badgeCount(view, NOW, DEFAULT_BADGE_PREFS)).toBe(1);
	});

	it("counts each runaway nobody cleared, like the bell's rows", () => {
		const runaway = (pid: number, cleared: boolean) => ({
			kind: "memory" as const,
			process: { name: "node", pid, start: pid, cpu: null, memory: 0 },
			since: NOW - MIN,
			cpu: null,
			cleared,
		});
		const view = viewOf([
			done,
			{
				...idle,
				usage: {
					memory: 0,
					cli: 0,
					cpu: null,
					runaways: [runaway(7, false), runaway(8, true), runaway(9, false)],
				},
			},
		]);
		expect(badgeCount(view, NOW, DEFAULT_BADGE_PREFS)).toBe(3);
		expect(badgeCount(view, NOW, { ...DEFAULT_BADGE_PREFS, show: false })).toBe(0);
	});
});

describe("the badge settings", () => {
	it("read back what was written", () => {
		const prefs = only("waiting", "failed");
		expect(readBadgePrefs(writeBadgePrefs(prefs))).toEqual(prefs);
	});

	it("default whatever doesn't read", () => {
		expect(readBadgePrefs(null)).toEqual(DEFAULT_BADGE_PREFS);
		expect(readBadgePrefs("{nope")).toEqual(DEFAULT_BADGE_PREFS);
		expect(readBadgePrefs(JSON.stringify({ show: false }))).toEqual(DEFAULT_BADGE_PREFS);
		expect(
			readBadgePrefs(JSON.stringify({ version: 2, show: "no", counts: ["failed", "x"] }))
		).toEqual({ show: true, counts: ["failed"] });
	});

	it("count updates for settings saved before updates were a reason", () => {
		expect(
			readBadgePrefs(JSON.stringify({ version: 1, show: false, counts: ["failed"] }))
		).toEqual({ show: false, counts: ["update", "failed"] });
	});

	it("switch one reason and keep settings order", () => {
		expect(switchReason(["failed"], "waiting", true)).toEqual(["waiting", "failed"]);
		expect(switchReason(["waiting", "failed"], "failed", false)).toEqual(["waiting"]);
	});
});

describe("watching the badge", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("tells the count at once and then only when it changes", () => {
		vi.useFakeTimers();
		const view = createViewStore();
		view.setState({ view: viewOf([done]) });
		const prefs = createStore<BadgePrefs>(() => DEFAULT_BADGE_PREFS);
		let now = NOW;
		const snoozed = {
			...crashed,
			inbox: inbox({ snoozed_until: NOW + MIN, snoozed_at: NOW }),
		};
		const set = vi.fn();
		const stop = watchBadge({ view, prefs, set, now: () => now });
		expect(set.mock.calls).toEqual([[1]]);

		view.setState({ view: viewOf([done, idle]) });
		expect(set.mock.calls).toEqual([[1]]);

		view.setState({ view: viewOf([done, ask, snoozed]) });
		prefs.setState({ counts: ["finished"] });
		prefs.setState({ show: false });
		expect(set.mock.calls).toEqual([[1], [2], [1], [0]]);

		prefs.setState(DEFAULT_BADGE_PREFS);
		now = NOW + 2 * MIN;
		vi.advanceTimersByTime(BADGE_RECHECK_MS);
		expect(set.mock.calls).toEqual([[1], [2], [1], [0], [2], [3]]);

		stop();
		view.setState({ view: viewOf([]) });
		expect(set).toHaveBeenCalledTimes(6);
	});
});
