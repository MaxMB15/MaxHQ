// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import {
	type ActionOutcome,
	type Agent,
	type AgentId,
	INBOX_CLEAR_SINCE,
	type Notice,
	type NoticePage,
} from "../bindings";
import type { ActionResult, DataSource } from "../data/source";
import { mockNotices } from "../data/mock-notices";
import { mockSource } from "../data/mock-source";
import {
	agent,
	attention,
	device,
	entities,
	link,
	MIN,
	NOW,
	project,
	workspace,
} from "../test/build";
import { BADGE_REASONS, type BadgeReason, badgeCount, DEFAULT_BADGE_PREFS } from "../view/badge";
import { DEFAULT_INBOX } from "../view/inbox";
import { applySnapshot, type ViewState } from "../view/replica";

import {
	bellCount,
	clearStepOf,
	createNoticeLog,
	stillEarlier,
	stillNow,
	earlierRows,
	hasMore,
	type InboxRow,
	NOTICE_PAGE,
	nowRows,
} from "./inbox";
import { takesClear } from "./dismiss";
import type { NoticeCalls } from "./requests";

/** The rows under Earlier when no agent wants anything. */
const logged = (notices: readonly Notice[]) => earlierRows(viewOf([]), notices, NOW, []);

const viewOf = (
	agents: Agent[],
	hidden: string[] = [],
	protocol: number = INBOX_CLEAR_SINCE
): ViewState =>
	applySnapshot({
		seq: 1,
		entities: [
			...entities({
				links: [link({ id: "mac", name: "Home Mac", device: "dev-mac", protocol })],
				devices: [device({ id: "dev-mac", name: "Home Mac" })],
				projects: [project("p1", "example-app"), project("p2", "hidden-app")],
				workspaces: [
					workspace({ id: "w1", project: "p1" }),
					workspace({ id: "w2", project: "p2" }),
					workspace({ id: "w3" }),
				],
				attention: [
					attention({ id: "e-ask", agent: "ask", created_at: NOW - 5 * MIN }),
					attention({ id: "e-q", agent: "question", kind: "question" }),
				],
				agents,
			}),
			{ entity: "hidden_projects" as const, device: "dev-mac", projects: hidden },
		],
	});

const ask = agent({
	id: "ask",
	title: "Release checklist",
	activity: { state: "needs_input", attention: "e-ask" },
});
const question = agent({
	id: "question",
	workspace: "w3",
	activity: { state: "needs_input", attention: "e-q" },
	last_activity_at: NOW,
});
const done = agent({ id: "done", activity: { state: "done_unread" }, last_activity_at: NOW });
const crashed = agent({
	id: "crashed",
	activity: { state: "error", reason: "exit 1" },
	last_activity_at: NOW - 10 * MIN,
});
const hidden = agent({ id: "hidden", workspace: "w2", activity: { state: "done_unread" } });
const sub = agent({ id: "sub", parent: "ask", activity: { state: "done_unread" } });
const idle = agent({ id: "idle" });

describe("the Now list", () => {
	const view = viewOf([ask, question, done, crashed, hidden, sub, idle], ["p2"]);

	it("holds exactly what the badge counts, for every choice of reasons", () => {
		const choices = [[], ...BADGE_REASONS.map((r) => [r]), BADGE_REASONS];
		for (const counts of choices) {
			expect(nowRows(view, NOW, counts)).toHaveLength(
				badgeCount(view, NOW, { show: true, counts })
			);
		}
		// Newest first: a prompt counts from when it asked, the rest from
		// their last activity.
		expect(nowRows(view, NOW, DEFAULT_BADGE_PREFS.counts).map((row) => row.agent)).toEqual([
			"done",
			"question",
			"ask",
			"crashed",
		]);
	});

	it("says what each agent wants and where it runs, and lets every row go", () => {
		const rows = nowRows(view, NOW, BADGE_REASONS);
		expect(rows.find((row) => row.agent === "ask")).toMatchObject({
			title: "Release checklist",
			place: "example-app",
			what: "Asking for permission",
			at: NOW - 5 * MIN,
			reason: "waiting",
			dismissible: true,
			stays: undefined,
		});
		expect(rows.find((row) => row.agent === "question")).toMatchObject({
			place: "Home Mac",
			what: "Asking you a question",
		});
		expect(rows.find((row) => row.agent === "done")).toMatchObject({
			what: "Done, not opened yet",
			reason: "finished",
			dismissible: true,
			stays: undefined,
		});
		expect(rows.find((row) => row.agent === "crashed")).toMatchObject({
			what: "Stopped with an error",
			reason: "failed",
			dismissible: true,
			stays: undefined,
		});
	});

	it("keeps a waiting or failed row whose maxd can't keep a clear, and says why", () => {
		const old = viewOf([ask, done, crashed], [], INBOX_CLEAR_SINCE - 1);
		expect(takesClear(old, "dev-mac")).toBe(false);
		expect(takesClear(viewOf([]), "dev-mac")).toBe(true);
		const rows = nowRows(old, NOW, BADGE_REASONS);
		expect(rows.find((row) => row.agent === "ask")).toMatchObject({
			dismissible: false,
			stays: "Stays until you answer it",
		});
		expect(rows.find((row) => row.agent === "crashed")).toMatchObject({
			dismissible: false,
			stays: "Stays until it runs again",
		});
		// Marking a finished agent seen works on any maxd.
		expect(rows.find((row) => row.agent === "done")).toMatchObject({
			dismissible: true,
			stays: undefined,
		});
	});

	it("leaves out what you cleared, keeps the count in step and counts what comes next", () => {
		const cleared = (over: Agent, through: number): Agent => ({
			...over,
			inbox: { ...DEFAULT_INBOX, cleared: through },
		});
		const after = viewOf([
			cleared(ask, NOW - 5 * MIN),
			question,
			done,
			cleared(crashed, NOW - 10 * MIN),
		]);
		const rows = nowRows(after, NOW, BADGE_REASONS);
		expect(rows.map((row) => row.agent)).toEqual(["done", "question"]);
		expect(rows).toHaveLength(badgeCount(after, NOW, DEFAULT_BADGE_PREFS));
		// A new prompt and a new failure count again.
		const next = viewOf([
			cleared(ask, NOW - 6 * MIN),
			cleared({ ...crashed, last_activity_at: NOW - MIN }, NOW - 10 * MIN),
		]);
		expect(nowRows(next, NOW, BADGE_REASONS).map((row) => row.agent)).toEqual([
			"crashed",
			"ask",
		]);
		expect(badgeCount(next, NOW, DEFAULT_BADGE_PREFS)).toBe(2);
	});

	it("gives the bell a count only while Show the badge is on", () => {
		const rows = nowRows(view, NOW, BADGE_REASONS);
		expect(bellCount(rows, DEFAULT_BADGE_PREFS)).toBe(4);
		expect(bellCount([], DEFAULT_BADGE_PREFS)).toBe(0);
		// Off, the bell can't say a number, nor that nothing needs you.
		expect(bellCount(rows, { ...DEFAULT_BADGE_PREFS, show: false })).toBeNull();
		expect(bellCount([], { ...DEFAULT_BADGE_PREFS, show: false })).toBeNull();
	});
});

const notice = (over: Partial<Notice> & { id: number }): Notice => ({
	device: "dev-mac",
	agent: "ask",
	kind: "finished",
	title: "Release checklist",
	project: "example-app",
	summary: null,
	at: NOW - over.id * MIN,
	read_at: null,
	...over,
});

describe("the Earlier list", () => {
	it("shows each notice's words and marks the ones whose agent is gone", () => {
		const view = viewOf([ask]);
		const rows = earlierRows(
			view,
			[
				notice({ id: 1, kind: "limit" }),
				notice({ id: 2, kind: "question", summary: "Which branch?", read_at: NOW }),
				notice({ id: 3, agent: "gone", project: null }),
			],
			NOW,
			BADGE_REASONS
		);
		expect(
			rows.map(({ what, unread, gone, place }) => ({ what, unread, gone, place }))
		).toEqual([
			{ what: "Hit a usage limit", unread: true, gone: false, place: "example-app" },
			{ what: "Which branch?", unread: false, gone: false, place: "example-app" },
			{ what: "Finished its turn", unread: true, gone: true, place: "Home Mac" },
		]);
	});

	it("shows a notice about an account, which has no agent to be gone", () => {
		const rows = earlierRows(
			viewOf([ask]),
			[notice({ id: 1, agent: null, kind: "reset_expiring", title: "Codex", project: null })],
			NOW,
			BADGE_REASONS
		);
		expect(rows.map(({ agent, what, gone, place }) => ({ agent, what, gone, place }))).toEqual([
			{
				agent: null,
				what: "A banked reset expires soon",
				gone: false,
				place: "Home Mac",
			},
		]);
	});

	it("says what each notice was about, so a run's opens its card", () => {
		const rows = earlierRows(
			viewOf([ask]),
			[
				notice({
					id: 2,
					agent: null,
					kind: "run_gate",
					title: "app v0.1.12 waits for macos-signing",
					project: null,
					summary: null,
				}),
				notice({
					id: 1,
					agent: null,
					kind: "reset_expiring",
					title: "Codex",
					project: null,
				}),
			],
			NOW,
			BADGE_REASONS
		);
		expect(rows.map(({ kind, what }) => ({ kind, what }))).toEqual([
			{ kind: "run_gate", what: "A run waits for your review" },
			{ kind: "reset_expiring", what: "A banked reset expires soon" },
		]);
	});

	it("leaves out what an agent in Now still wants, and keeps what came before", () => {
		const view = viewOf([ask, question, done, crashed]);
		const notices = [
			// What Now shows: the turn that just ended, the question asked 2
			// minutes ago and the prompt asked 5 minutes ago.
			notice({ id: 1, agent: "done", at: NOW }),
			notice({ id: 2, agent: "question", kind: "question", at: NOW - 2 * MIN }),
			notice({ id: 3, kind: "permission", at: NOW - 5 * MIN }),
			// A CLI that exits logs nothing, so an error notice is an
			// earlier prompt's.
			notice({ id: 4, agent: "crashed", kind: "error", at: NOW - 10 * MIN }),
			// What came before.
			notice({ id: 5, kind: "permission", at: NOW - 30 * MIN }),
			notice({ id: 6, agent: "done", at: NOW - 40 * MIN }),
		];
		const keys = (counts: readonly BadgeReason[]) =>
			earlierRows(view, notices, NOW, counts).map((row) => row.key);
		expect(keys(BADGE_REASONS)).toEqual(["dev-mac-4", "dev-mac-5", "dev-mac-6"]);
		// With Finished off, Now leaves the finished agent out, so Earlier
		// keeps its notice.
		expect(keys(["waiting", "failed"])).toEqual([
			"dev-mac-1",
			"dev-mac-4",
			"dev-mac-5",
			"dev-mac-6",
		]);
	});

	it("says an agent you cleared from Now still waits on you", () => {
		const view = viewOf([{ ...ask, inbox: { ...DEFAULT_INBOX, cleared: NOW - 5 * MIN } }]);
		const rows = earlierRows(
			view,
			[
				notice({ id: 1, kind: "permission", at: NOW - 5 * MIN }),
				notice({ id: 2, kind: "permission", at: NOW - 30 * MIN }),
			],
			NOW,
			BADGE_REASONS
		);
		expect(rows.map(({ key, stays, dismissible }) => ({ key, stays, dismissible }))).toEqual([
			{ key: "dev-mac-1", stays: "Still waiting on you in the agent", dismissible: false },
			{ key: "dev-mac-2", stays: undefined, dismissible: false },
		]);
	});

	it("shows each of the sample's prompts once", async () => {
		const source = mockSource({ now: () => NOW, tick: false });
		const view = applySnapshot(await source.snapshot());
		const page = await source.listNotices(NOTICE_PAGE);
		const notices = page.status === "ok" ? page.data.notices : [];
		const current = nowRows(view, NOW, BADGE_REASONS);
		const earlier = earlierRows(view, notices, NOW, BADGE_REASONS);
		expect(current.find((row) => row.title === "Release checklist")?.what).toBe(
			"Asking for permission"
		);
		// Nothing in Earlier is about an agent in Now since it began to count.
		for (const row of current) {
			expect(earlier.filter((past) => past.agent === row.agent && past.at >= row.at)).toEqual(
				[]
			);
		}
		expect(earlier.length).toBeLessThan(notices.length);
	});
});

const nowRow = (over: Partial<InboxRow> & { agent: AgentId }): InboxRow => ({
	key: `now-${over.agent}`,
	title: over.agent,
	place: "example-app",
	what: "Asking for permission",
	at: NOW - MIN,
	unread: true,
	reason: "waiting",
	dismissible: true,
	gone: false,
	...over,
});

const outcome = (data: ActionOutcome): ActionResult[] => [{ status: "ok", data }];

describe("the notice log", () => {
	const logOver = (
		calls: NoticeCalls,
		setInbox = vi.fn<DataSource["setInbox"]>(async () => outcome({ status: "done" }))
	) => {
		const markSeen = vi.fn<DataSource["markSeen"]>(async () => ({ status: "ok", data: null }));
		const log = createNoticeLog({ ...calls, markSeen, setInbox }, () => NOW);
		return { log, markSeen, setInbox };
	};
	// Every kind of Now row, and one whose maxd can't keep a clear.
	const rows = [
		nowRow({ agent: "done", reason: "finished", at: NOW }),
		nowRow({ agent: "ask", at: NOW - 5 * MIN }),
		nowRow({ agent: "crashed", reason: "failed", at: NOW - 10 * MIN }),
		nowRow({ agent: "old", dismissible: false }),
	];
	const clears = (setInbox: ReturnType<typeof logOver>["setInbox"]) =>
		setInbox.mock.calls.map(([agents, change]) => [agents, change]);

	it("loads a page and brings more a page at a time", async () => {
		const { log } = logOver(mockNotices(() => NOW));
		await log.load();
		const first = log.store.getState().page;
		expect(first?.notices).toHaveLength(NOTICE_PAGE);
		expect(first && hasMore(first)).toBe(true);
		await log.more();
		const all = log.store.getState().page;
		expect(all?.notices).toHaveLength(27);
		expect(all && hasMore(all)).toBe(false);
		const times = all?.notices.map((n) => n.at) ?? [];
		expect(times).toEqual([...times].sort((a, b) => b - a));
	});

	it("marks every notice read and takes every Now row out", async () => {
		const calls = mockNotices(() => NOW);
		const { log, markSeen, setInbox } = logOver(calls);
		await log.load();
		expect(log.store.getState().page?.unread).toBe(4);
		await log.leave("read", rows, logged).go();
		expect(markSeen.mock.calls).toEqual([["done"]]);
		// Waiting and failed rows clear up to when they began to count.
		expect(clears(setInbox)).toEqual([
			[["ask"], { change: "clear", through: NOW - 5 * MIN }],
			[["crashed"], { change: "clear", through: NOW - 10 * MIN }],
		]);
		expect(log.store.getState().page?.unread).toBe(0);
		expect(log.store.getState().failed).toBeNull();
		await log.load();
		expect(log.store.getState().page?.notices.every((n) => n.read_at !== null)).toBe(true);
	});

	it("asks nothing of a device before it goes on, and puts the rows back", async () => {
		const calls = mockNotices(() => NOW);
		const read = vi.spyOn(calls, "readNotices");
		const { log, markSeen, setInbox } = logOver(calls);
		await log.load();
		const { back } = log.leave("read", rows, logged);
		const { leaving } = log.store.getState();
		// What stays: the row its maxd can't clear, and one whose agent asks again.
		const again = nowRow({ agent: "ask", at: NOW });
		expect(stillNow([...rows, again], leaving).map((row) => [row.agent, row.at])).toEqual([
			["old", NOW - MIN],
			["ask", NOW],
		]);
		expect(stillEarlier([nowRow({ agent: "ask" })], leaving)[0]?.unread).toBe(false);
		back();
		expect(stillNow(rows, log.store.getState().leaving)).toEqual(rows);
		expect(log.store.getState().page?.unread).toBe(4);
		for (const call of [markSeen, setInbox, read]) expect(call).not.toHaveBeenCalled();
	});

	it("marks one agent's notices read on its own", async () => {
		const calls = mockNotices(() => NOW);
		await calls.readNotices("agent-release");
		const page = await calls.listNotices(500);
		const unread = page.status === "ok" ? page.data.notices.filter((n) => !n.read_at) : [];
		expect(unread.map((n) => n.agent)).not.toContain("agent-release");
		expect(unread.length).toBeGreaterThan(0);
	});

	it("dismisses one row and reads its agent's notices", async () => {
		const calls = mockNotices(() => NOW);
		const readNotices = vi.spyOn(calls, "readNotices");
		const { log, markSeen, setInbox } = logOver(calls);
		await log.load();
		const page = log.store.getState().page;
		const agent = page?.notices.find((n) => n.read_at === null)?.agent ?? "";
		const theirs = page?.notices.filter((n) => n.agent === agent && n.read_at === null) ?? [];
		expect(theirs.length).toBeGreaterThan(0);
		const failed = nowRow({ agent, reason: "failed", at: NOW - 3 * MIN });
		await log.dismiss(failed);
		// Clearing it is the caller's, as that one has an Undo.
		expect(clearStepOf(failed)).toEqual({
			agents: [agent],
			change: { change: "clear", through: NOW - 3 * MIN },
		});
		expect(clearStepOf({ ...failed, through: NOW })?.change).toEqual({
			change: "clear",
			through: NOW,
		});
		expect(clearStepOf({ ...failed, dismissible: false })).toBeNull();
		expect(clearStepOf(nowRow({ agent: "done", reason: "finished" }))).toBeNull();
		expect(markSeen).not.toHaveBeenCalled();
		expect(readNotices).toHaveBeenCalledWith(agent);
		const after = log.store.getState().page;
		expect(after?.unread).toBe(4 - theirs.length);
		expect(after?.notices.filter((n) => n.agent === agent && n.read_at === null)).toEqual([]);
		// A finished row is marked seen, and one that can't go stays.
		await log.dismiss(nowRow({ agent: "done", reason: "finished" }));
		await log.dismiss(nowRow({ agent: "old", dismissible: false }));
		expect(markSeen.mock.calls).toEqual([["done"]]);
		// One about an account has no agent to read or clear.
		const reads = readNotices.mock.calls.length;
		await log.dismiss({ ...nowRow({ agent: "account" }), agent: null });
		expect(readNotices).toHaveBeenCalledTimes(reads);
		expect(setInbox).not.toHaveBeenCalled();
	});

	it("says why a row didn't clear", async () => {
		const refused = vi.fn<DataSource["setInbox"]>(async () =>
			outcome({ status: "refused", reason: "maxd on devbox is too old for this" })
		);
		const { log } = logOver(
			mockNotices(() => NOW),
			refused
		);
		await log.load();
		await log.leave("read", rows, logged).go();
		expect(log.store.getState().failed).toBe("maxd on devbox is too old for this.");
	});

	it("clears every notice and takes every Now row out", async () => {
		const { log, markSeen, setInbox } = logOver(mockNotices(() => NOW));
		await log.load();
		await log.leave("clear", rows, logged).go();
		expect(markSeen.mock.calls).toEqual([["done"]]);
		expect(setInbox).toHaveBeenCalledTimes(2);
		expect(log.store.getState().page).toEqual({ notices: [], total: 0, unread: 0 });
		await log.load();
		expect(log.store.getState().page?.total).toBe(0);
	});

	it("clears nothing you haven't seen, and shows what came in during the Undo", async () => {
		const calls = mockNotices(() => NOW);
		const { data: before } = (await calls.listNotices(50)) as { data: NoticePage };
		const late = { ...before.notices[0]!, id: 9_999, at: NOW, read_at: null };
		let came: Notice[] = [];
		const clearNotices = vi.fn(calls.clearNotices);
		const { log } = logOver({
			...calls,
			clearNotices,
			listNotices: async (limit) => ({
				status: "ok",
				data: { ...before, notices: [...came, ...before.notices].slice(0, limit) },
			}),
		});
		await log.load();
		const { go } = log.leave("clear", [], logged);
		const shown = () => {
			const { page, leaving } = log.store.getState();
			return stillEarlier(logged(page!.notices), leaving).map((row) => row.key);
		};
		expect(shown()).toEqual([]);
		came = [late];
		await log.load();
		expect(shown()).toEqual([`${late.device}-9999`]);

		await go();
		expect(clearNotices).not.toHaveBeenCalled();
		expect(log.store.getState().failed).toMatch(/^Something new came in/);
		expect(shown()).toContain(`${late.device}-9999`);
		// One that came in after the next press shows under Now, so nothing goes unseen.
		came = [];
		await log.load();
		const next = log.leave("clear", [], () => []);
		came = [late];
		await next.go();
		expect(clearNotices).toHaveBeenCalledOnce();
		clearNotices.mockClear();
		// You've seen it now.
		await log.load();
		await log.leave("clear", [], logged).go();
		expect(clearNotices).toHaveBeenCalledOnce();
		expect(log.store.getState().page).toEqual({ notices: [], total: 0, unread: 0 });
	});

	it("loads again and says why when a call fails", async () => {
		const calls = mockNotices(() => NOW);
		const { log } = logOver({
			...calls,
			clearNotices: async () => ({
				status: "error",
				error: { kind: "not_connected", device: "devbox" },
			}),
		});
		await log.load();
		await log.leave("clear", [], logged).go();
		expect(log.store.getState().failed).toBe("devbox isn't connected");
		expect(log.store.getState().page?.total).toBe(27);
	});
});
