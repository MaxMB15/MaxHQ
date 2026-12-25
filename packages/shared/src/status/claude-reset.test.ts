// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";

import {
	type Account,
	type AccountId,
	CLAUDE_RESETS_SINCE,
	type ResetNote,
	type Usage,
} from "../bindings";
import type { DataSource } from "../data/source";
import type { DeviceSettings } from "../fleet/wire";
import { account, agent, entities, link, MIN, NOW } from "../test/build";
import { applySnapshot, type ViewState } from "../view/replica";
import {
	afterRefill,
	fullWithZone,
	noteChoices,
	notedReset,
	noteHome,
	noteLine,
	refillLine,
	resetLogins,
	saveNote,
	usagePageTitle,
	wasRefilled,
} from "./claude-reset";
import { CHECK_AGAIN, resetVisits } from "./reset-visit";

const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** A reading of the week, `used` percent used. */
const week = (used: number | null, over: Partial<Usage> = {}): Usage => ({
	checked_at: NOW,
	source: "claude_probe",
	windows: [
		{ scope: null, window_minutes: 10_080, used_percent: used, resets_at: NOW + 3 * DAY },
	],
	...over,
});

const mac = account({ id: "acct-mac", usage: week(41) });
const server = account({ id: "acct-server", device: "dev-server", usage: week(41) });

const note = (over: Partial<ResetNote> = {}): ResetNote => ({
	account: mac.id,
	count: 1,
	expires_at: NOW + 9 * HOUR,
	...over,
});

/** The Mac and a server, each with its own login of one plan. */
const viewOf = ({
	notes = [],
	protocol = CLAUDE_RESETS_SINCE,
	accounts = [mac, server],
	waiting = [],
}: {
	notes?: ResetNote[];
	protocol?: number;
	accounts?: Account[];
	waiting?: string[];
} = {}): ViewState =>
	applySnapshot({
		seq: 1,
		entities: [
			...entities({
				accounts,
				links: [
					link({ id: "l-server", device: "dev-server", name: "Server", protocol }),
					link({
						id: "l-mac",
						device: "dev-mac",
						name: "Mac",
						route: { type: "local" },
						protocol,
					}),
				],
				agents: waiting.map((id) =>
					agent({
						id,
						account: mac.id,
						activity: { state: "waiting_for_limit_reset", resets_at: NOW + DAY },
					})
				),
			}),
			{
				entity: "device_settings",
				device: "dev-mac",
				default_permission: "auto",
				workspace_network: null,
				workspace_pool: null,
				reset_notes: notes,
			} as never,
		],
	} as never);

describe("the logins that hold resets", () => {
	it("are Claude's own subscription logins", () => {
		const logins = [
			mac,
			account({ id: "token", login: "setup_token" }),
			account({ id: "api-key", plan: null }),
			account({ id: "codex", vendor: "codex" }),
			account({ id: "local", login: "model_server" }),
			account({ id: "no-plan-yet", plan: null, usage: week(3) }),
		];
		expect(resetLogins({ logins }).map((a) => a.id)).toEqual(["acct-mac", "no-plan-yet"]);
	});

	it("say who to be signed in as on Claude's page", () => {
		expect(usagePageTitle(mac)).toBe(
			"Opens Claude's Usage page. Sign in there as someone@example.com."
		);
		expect(usagePageTitle({ ...mac, email: null })).toBe("Opens Claude's Usage page.");
	});
});

describe("a noted reset", () => {
	it("reads the way Codex's banked resets do, and warns as its date comes close", () => {
		expect(noteLine(note(), NOW)).toEqual({ text: "1 reset, until Sun 23:48", tone: "warn" });
		expect(noteLine(note({ count: 2, expires_at: NOW + 4 * DAY }), NOW)).toEqual({
			text: "2 resets, until Thu 14:48",
			tone: "quiet",
		});
		expect(
			noteLine(note({ expires_at: new Date(2026, 10, 6, 14, 48).getTime() }), NOW).text
		).toBe("1 reset, until Nov 6 14:48");
		expect(noteLine(note({ expires_at: null }), NOW)).toEqual({
			text: "1 reset",
			tone: "quiet",
		});
	});

	it("shows on the plan whichever login has it, and goes at its date", () => {
		const view = viewOf({ notes: [note()] });
		expect(notedReset(view, [server, mac], NOW)?.login.id).toBe("acct-mac");
		expect(notedReset(view, [server, mac], NOW + 9 * HOUR)).toBeNull();
		expect(notedReset(viewOf({ notes: [note({ count: 0 })] }), [mac], NOW)).toBeNull();
		expect(notedReset(viewOf(), [mac], NOW)).toBeNull();
	});

	it("offers tonight and in a week, each to the end of its day", () => {
		expect(noteChoices(NOW).map(({ id, until }) => [id, new Date(until).toString()])).toEqual([
			["tonight", new Date(2026, 9, 25, 23, 59).toString()],
			["week", new Date(2026, 10, 1, 23, 59).toString()],
		]);
		expect(fullWithZone(noteChoices(NOW)[0]!.until)).toMatch(
			/^Sunday, October 25 at 23:59 \S+$/
		);
	});

	it("goes on the Mac's own login first, and says why none can take one", () => {
		expect(noteHome(viewOf(), [server, mac]).login?.id).toBe("acct-mac");
		expect(noteHome(viewOf(), [server]).login?.id).toBe("acct-server");
		expect(noteHome(viewOf({ protocol: CLAUDE_RESETS_SINCE - 1 }), [mac]).blocked).toBe(
			"Update maxd on Mac to note a reset."
		);
	});

	it("saves with the device's other settings, beside other accounts' notes", async () => {
		const sent: DeviceSettings[] = [];
		const source: Pick<DataSource, "setDeviceSettings"> = {
			setDeviceSettings: async (settings) => {
				sent.push(settings);
				return { status: "ok", data: { status: "done" } };
			},
		};
		const other = note({ account: "acct-other" });
		const view = viewOf({ notes: [other, note({ refilled_at: NOW })] });
		expect(await saveNote(source, view, mac, { count: 2, until: NOW + DAY })).toBeNull();
		expect(await saveNote(source, view, mac, null)).toBeNull();
		expect(sent.map((one) => one.reset_notes)).toEqual([
			// Saving answers the question a refill left.
			[other, { account: "acct-mac", count: 2, expires_at: NOW + DAY }],
			[other],
		]);
		expect(sent[0]).toMatchObject({ device: "dev-mac", default_permission: "auto" });
	});

	it("says why it couldn't be saved", async () => {
		const refuses: Pick<DataSource, "setDeviceSettings"> = {
			setDeviceSettings: async () => ({
				status: "ok",
				data: { status: "refused", reason: "the disk is full" },
			}),
		};
		expect(await saveNote(refuses, viewOf(), mac, { count: 1, until: null })).toBe(
			"The disk is full."
		);
	});

	it("counts down once you say a refill used one", () => {
		const until = NOW + 9 * HOUR;
		expect(afterRefill(note({ count: 2, refilled_at: NOW }), true)).toEqual({
			count: 1,
			until,
		});
		expect(afterRefill(note({ count: 1 }), true)).toBeNull();
		expect(afterRefill(note({ count: 1 }), false)).toEqual({ count: 1, until });
	});
});

describe("a refill", () => {
	const later = (used: number | null, over: Partial<Usage> = {}) =>
		week(used, { checked_at: NOW + MIN, ...over });

	it("shows only in a later reading that's far lower before the reset time", () => {
		expect(wasRefilled(week(100), later(0))).toBe(true);
		expect(wasRefilled(week(41), later(1))).toBe(true);
		expect(wasRefilled(week(100), later(97)), "the same limit").toBe(false);
		expect(wasRefilled(week(41), later(42)), "used more").toBe(false);
		expect(wasRefilled(week(41), week(0)), "the same reading").toBe(false);
		expect(
			wasRefilled(week(100), week(0, { checked_at: NOW + 3 * DAY })),
			"it reset by itself"
		).toBe(false);
		expect(wasRefilled(week(null), later(0))).toBe(false);
		expect(wasRefilled(week(41), later(0, { windows: [] }))).toBe(false);
		expect(wasRefilled(null, later(0))).toBe(false);
	});

	it("says how many waiting agents went on, and is forgotten after a while", () => {
		const refill = { at: NOW, waited: ["a", "b", "gone"] };
		const still = viewOf({ waiting: ["a", "b"] });
		expect(refillLine(still, refill, null, NOW)).toBe("Refilled just now.");
		const wentOn = applySnapshot({
			seq: 2,
			entities: entities({
				agents: [agent({ id: "a" }), agent({ id: "b" })],
			}),
		} as never);
		expect(refillLine(wentOn, refill, null, NOW + 4 * MIN)).toBe(
			"Refilled 4 min ago. 2 agents went on."
		);
		expect(refillLine(wentOn, refill, null, NOW + 11 * MIN)).toBeNull();
		// One that waits for your answer stays.
		expect(refillLine(wentOn, undefined, NOW, NOW + 20 * MIN)).toBe("Refilled 20 min ago.");
	});
});

describe("a visit to Claude's page", () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	const setup = (waiting: string[] = []) => {
		const asked: (AccountId | null)[] = [];
		const store = createStore(() => ({ view: viewOf({ waiting }) }));
		const visits = resetVisits({
			source: {
				refreshUsage: async (id) => {
					asked.push(id);
					return { status: "ok", data: null };
				},
			},
			view: store,
			now: () => NOW,
		});
		const reads = (used: number, at: number) =>
			store.setState({
				view: viewOf({
					accounts: [{ ...mac, usage: week(used, { checked_at: at }) }, server],
				}),
			});
		return { asked, visits, reads };
	};

	it("checks the plan's logins once you're back, and again a minute later", () => {
		const { asked, visits } = setup();
		visits.returned();
		expect(asked, "nothing without a visit").toEqual([]);
		visits.opened(["acct-mac", "acct-server"]);
		expect(asked, "nothing while you're away").toEqual([]);
		visits.returned();
		visits.returned();
		expect(asked).toEqual(["acct-mac", "acct-server"]);
		vi.advanceTimersByTime(CHECK_AGAIN);
		expect(asked).toEqual(["acct-mac", "acct-server", "acct-mac", "acct-server"]);
		vi.advanceTimersByTime(10 * CHECK_AGAIN);
		visits.returned();
		expect(asked).toHaveLength(4);
	});

	it("says refilled only once a reading shows it, for every login of the plan", () => {
		const { asked, visits, reads } = setup(["a"]);
		visits.opened(["acct-mac", "acct-server"]);
		visits.returned();
		reads(42, NOW + MIN);
		expect(visits.store.getState().refills.size).toBe(0);
		reads(0, NOW + 2 * MIN);
		const refill = { at: NOW, waited: ["a"] };
		expect([...visits.store.getState().refills]).toEqual([
			["acct-mac", refill],
			["acct-server", refill],
		]);
		// It knows, so the second check isn't needed.
		vi.advanceTimersByTime(CHECK_AGAIN);
		expect(asked).toHaveLength(2);
	});
});
