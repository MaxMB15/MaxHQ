// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import {
	type Agent,
	type AttentionEvent,
	INBOX_CLEAR_SINCE,
	type InboxChange,
	PUT_BACK_SINCE,
	type Timestamp,
} from "../bindings";
import type { DataSource } from "../data/source";
import { handledNotifications, type PushTarget } from "../push/push";
import { newPrompts, stillWaiting } from "../push/arrivals";
import { agent, attention, entities, link, MIN, NOW, project, workspace } from "../test/build";
import { changeInbox, createInboxNotices, undoNotice } from "../ui/inbox-notice";
import { badgeCount, DEFAULT_BADGE_PREFS, needsYouNow, waitsQuietly } from "../view/badge";
import { apply, DEFAULT_INBOX } from "../view/inbox";
import { inboxMenu } from "../view/inbox-actions";
import { applySnapshot, type ViewState } from "../view/replica";
import { needsYouList } from "../view/select";
import { createViewStore } from "../view/store";

import { nowRows } from "./inbox";

const action = (id: string, owner: string, ago: number, laterUntil: number | null = null) =>
	attention({
		id,
		agent: owner,
		kind: "action",
		summary: `Plug in ${id}`,
		options: [],
		created_at: NOW - ago,
		action: {
			ask: {
				title: `Plug in ${id}`,
				why: "To test",
				need: "optional",
				device: "dev-mac",
				device_name: "Mac",
			},
			clock: { alerted_at: NOW - ago, later_until: laterUntil },
			item: `maxhq-action-${id}`,
		},
	});

const viewOf = (
	agents: Agent[],
	events: AttentionEvent[],
	protocol: number = PUT_BACK_SINCE
): ViewState =>
	applySnapshot({
		seq: 1,
		entities: entities({
			links: [link({ id: "mac", device: "dev-mac", protocol })],
			projects: [project("p1", "notes-app")],
			workspaces: [workspace({ id: "w1", project: "p1", device: "dev-mac" })],
			attention: events,
			agents,
		}),
	});

const asks = agent({
	id: "asks",
	title: "Release checklist",
	activity: { state: "needs_input", attention: "e1" },
});
const prompt = attention({ id: "e1", agent: "asks", created_at: NOW - 5 * MIN });
const cleared = (of: Agent, through: Timestamp): Agent => ({
	...of,
	inbox: { ...DEFAULT_INBOX, cleared: through },
});

/** What tells you that agents need you: the box, the bell and the badge. */
const told = (view: ViewState) => ({
	box: needsYouList(view, NOW).now.map((item) => item.agent.id),
	bell: nowRows(view, NOW, DEFAULT_BADGE_PREFS.counts).map((row) => row.what),
	badge: badgeCount(view, NOW, DEFAULT_BADGE_PREFS),
});

describe("a prompt you dismissed", () => {
	const quiet = cleared(asks, prompt.created_at);

	it("leaves the box, the bell and the badge, and its row says so quietly", () => {
		const before = viewOf([asks], [prompt]);
		expect(told(before)).toEqual({
			box: ["asks"],
			bell: ["Asking for permission"],
			badge: 1,
		});
		expect(waitsQuietly(before, asks, NOW)).toBe(false);
		const view = viewOf([quiet], [prompt]);
		expect(told(view)).toEqual({ box: [], bell: [], badge: 0 });
		expect(needsYouNow(view, quiet, NOW)).toBe(false);
		expect(waitsQuietly(view, quiet, NOW)).toBe(true);
	});

	it("doesn't hide what the agent asks next", () => {
		const next = attention({ id: "e2", agent: "asks", kind: "question", created_at: NOW });
		const view = viewOf(
			[{ ...quiet, activity: { state: "needs_input", attention: "e2" } }],
			[next]
		);
		expect(told(view)).toEqual({
			box: ["asks"],
			bell: ["Asking you a question"],
			badge: 1,
		});
	});

	it("covers the same prompt on its sub-agent", () => {
		const sub = agent({
			id: "sub",
			parent: "asks",
			activity: { state: "needs_input", attention: "e1" },
		});
		expect(told(viewOf([quiet, sub], [prompt])).box).toEqual([]);
		expect(told(viewOf([asks, sub], [prompt])).box).toEqual(["asks", "sub"]);
	});

	it("leaves the phone's notifications, banners and buzzes alone", () => {
		const target: PushTarget = { agent: "asks", attention: "e1", options: [] };
		const presented = [{ id: "needs-input:e1", target }];
		expect(handledNotifications(presented, viewOf([asks], [prompt]), null, NOW)).toEqual([]);
		const view = viewOf([quiet], [prompt]);
		expect(handledNotifications(presented, view, null, NOW)).toEqual(["needs-input:e1"]);
		expect(newPrompts(new Set(), view, NOW).arrived).toEqual([]);
		expect(stillWaiting(view, { agent: asks, attention: "e1", event: prompt })).toBe(false);
	});
});

describe("actions you dismissed", () => {
	const works = agent({ id: "works", activity: { state: "busy" } });
	const events = [action("a1", "works", 9 * MIN), action("a2", "works", 3 * MIN)];

	it("go together, and one asked later still shows", () => {
		const [row] = nowRows(viewOf([works], events), NOW, ["waiting"]);
		expect(row).toMatchObject({ at: NOW - 9 * MIN, through: NOW - 3 * MIN });
		expect(told(viewOf([cleared(works, NOW - 3 * MIN)], events))).toEqual({
			box: [],
			bell: [],
			badge: 0,
		});
		expect(told(viewOf([cleared(works, NOW - 9 * MIN)], events))).toEqual({
			box: ["works"],
			bell: ["To do: Plug in a2"],
			badge: 1,
		});
	});

	it("still read as dismissed while an update shows", () => {
		const update = { message: "iOS passes", at: NOW };
		const quiet = { ...cleared(works, NOW - 3 * MIN), update };
		const view = viewOf([quiet], events);
		expect(told(view).bell).toEqual(["Update: iOS passes"]);
		expect(waitsQuietly(view, quiet, NOW)).toBe(true);
	});

	it("leave one you put off with Later where it is", () => {
		const later = [action("a1", "works", 9 * MIN, NOW + MIN)];
		const list = needsYouList(viewOf([cleared(works, NOW)], later), NOW);
		expect(list.now).toEqual([]);
		expect(list.later.map((item) => item.agent.id)).toEqual(["works"]);
	});
});

describe("the menu's Dismiss", () => {
	const menuOf = (of: Agent, protocol?: number) =>
		inboxMenu(viewOf([of], [prompt], protocol), [of], NOW);

	it("dismisses what waits, and puts back what you dismissed", () => {
		const waiting = menuOf(asks);
		expect(waiting.dismiss?.label).toBe("Dismiss notification");
		expect(waiting.dismiss?.steps).toEqual([
			{ agents: ["asks"], change: { change: "clear", through: prompt.created_at } },
		]);
		expect(waiting.putBack).toBeNull();
		const quiet = menuOf(cleared(asks, NOW));
		expect(quiet.dismiss).toBeNull();
		expect(quiet.putBack?.steps).toEqual([
			{ agents: ["asks"], change: { change: "put_back", cleared: null } },
		]);
	});

	it("offers only what the device's maxd takes, and nothing when nothing waits", () => {
		expect(menuOf(asks, INBOX_CLEAR_SINCE - 1).dismiss).toBeNull();
		expect(menuOf(cleared(asks, NOW), PUT_BACK_SINCE - 1).putBack).toBeNull();
		expect(menuOf(agent({ id: "idle" })).dismiss).toBeNull();
	});
});

describe("Undo after a Dismiss", () => {
	const dismissing = async (of: Agent, protocol?: number) => {
		const store = createViewStore();
		store.setState({ view: viewOf([of], [prompt], protocol) });
		const setInbox = vi.fn<DataSource["setInbox"]>(async () => [
			{ status: "ok", data: { status: "done" } },
		]);
		const notices = createInboxNotices({ setInbox } as unknown as DataSource, store, () => NOW);
		const change: InboxChange = { change: "clear", through: prompt.created_at };
		await changeInbox(notices, [{ agents: ["asks"], change }]);
		return { notices, setInbox };
	};

	it("puts the mark back to what it was", async () => {
		const { notices, setInbox } = await dismissing(cleared(asks, 7));
		expect(notices.store.getState().notice).toMatchObject({
			text: "Dismissed Release checklist",
			undoes: true,
		});
		expect(undoNotice(notices)).toBe(true);
		const back: InboxChange = { change: "put_back", cleared: 7 };
		expect(setInbox).toHaveBeenLastCalledWith(["asks"], back);
		const inbox = { ...DEFAULT_INBOX, cleared: prompt.created_at };
		expect(apply(inbox, back, NOW).cleared).toBe(7);
		expect(apply(inbox, { ...back, cleared: null }, NOW).cleared).toBeNull();
	});

	it("isn't offered where the device can't take it back", async () => {
		const { notices, setInbox } = await dismissing(asks, PUT_BACK_SINCE - 1);
		expect(notices.store.getState().notice?.undoes).toBe(false);
		expect(undoNotice(notices)).toBe(false);
		expect(setInbox).toHaveBeenCalledTimes(1);
	});
});
