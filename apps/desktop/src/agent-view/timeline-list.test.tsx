// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Profiler } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { ServicesProvider } from "@/app/services";
import { mockSource } from "@/data/mock-source";
import { countRenders } from "@/test/renders";
import { type RowContext, RowProvider } from "@maxhq/shared/agent-view/context";
import type { DataSource } from "@maxhq/shared/data/source";
import type { TimelineItem, TimelineUpdate } from "@maxhq/shared/bindings";
import { agent, entities, NOW } from "@maxhq/shared/test/build";
import { timelineItem, wentBack } from "@maxhq/shared/timeline/build";
import { openTimeline, type Timeline } from "@maxhq/shared/timeline/store";

import { type Covered, CoveredContext } from "./conversation-cards";
import { type JumpTarget, seekItem } from "./jump";
import { askForRequest, clearRequests } from "./request";
import { STEPS_KEY } from "./steps-pref";
import { clearSnapshots, TimelineList } from "./timeline-list";

const ROW = 100;

// The engine's own collector, which a new context gets once the flag is on.
// The app's types leave out Node's, so these are the two calls it needs.
type Builtins = {
	getBuiltinModule(id: "node:v8"): { setFlagsFromString: (flags: string) => void };
	getBuiltinModule(id: "node:vm"): { runInNewContext: (code: string) => unknown };
};
const node = (globalThis as unknown as { process: Builtins }).process;
node.getBuiltinModule("node:v8").setFlagsFromString("--expose-gc");
const collectGarbage = node.getBuiltinModule("node:vm").runInNewContext("gc") as () => void;

// jsdom lays nothing out, so give the list a window and every row a height.
// A hidden pane is out of the page, where everything measures zero.
let height = 600;

// Whatever watches the scroller's size, called back when the test resizes it.
const watching = new Map<Element, Set<() => void>>();

class FakeResizeObserver {
	private readonly targets = new Set<Element>();
	private readonly notify: () => void;

	constructor(callback: ResizeObserverCallback) {
		this.notify = () => callback([], this as unknown as ResizeObserver);
	}

	observe(target: Element) {
		this.targets.add(target);
		const set = watching.get(target) ?? new Set();
		set.add(this.notify);
		watching.set(target, set);
	}

	unobserve(target: Element) {
		this.targets.delete(target);
		watching.get(target)?.delete(this.notify);
	}

	disconnect() {
		for (const target of this.targets) this.unobserve(target);
	}
}

const resized = (target: Element) => {
	for (const notify of [...(watching.get(target) ?? [])]) notify();
};

// Like a browser: a write past either end stops there, a write that moves fires
// a scroll event, and a hidden element ignores it.
const scrollTo = function (this: Element, options?: ScrollToOptions | number) {
	if (height === 0 || typeof options !== "object") return;
	const max = Math.max(this.scrollHeight - this.clientHeight, 0);
	const top = Math.min(Math.max(options.top ?? this.scrollTop, 0), max);
	if (top === this.scrollTop) return;
	this.scrollTop = top;
	this.dispatchEvent(new Event("scroll"));
};

beforeAll(() => {
	vi.stubGlobal("ResizeObserver", FakeResizeObserver);
	vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(() => height);
	vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(800);
	vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(ROW);
	// The scroller's content is the sizer the virtualizer sets the height of.
	vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
		if (height === 0) return 0;
		const sizer = this.firstElementChild;
		const size = sizer instanceof HTMLElement ? parseFloat(sizer.style.height) : 0;
		return Math.max(height, size || 0);
	});
	Element.prototype.scrollTo = scrollTo as Element["scrollTo"];
});

afterAll(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	Reflect.deleteProperty(Element.prototype, "scrollTo");
});

afterEach(() => {
	height = 600;
	watching.clear();
	clearSnapshots();
	clearRequests();
	target = null;
});

const say = (n: number): TimelineItem =>
	timelineItem(
		{ kind: "assistant_message", text: `Message ${n}`, streaming: false },
		{ id: `m${n}`, ordinal: n }
	);

const reset = (count: number, hasOlder: boolean, seq = 1): TimelineUpdate => ({
	type: "reset",
	seq,
	items: Array.from({ length: count }, (_, n) => say(1000 + n)),
	has_older: hasOlder,
});

// What a jump goes through, as the list last gave it.
let target: JumpTarget | null = null;
const setTarget = (next: JumpTarget | null) => {
	target = next;
};

// Without `busy`, the view has no such agent, as with a sub-agent that finished.
const openList = (busy = false) => {
	let push: (update: TimelineUpdate) => void = () => {};
	const loadOlder = vi.fn(async () => ({ status: "ok" as const, data: null }));
	const mock = mockSource({ tick: false });
	const source = {
		...mock,
		snapshot: async () => {
			const view = await mock.snapshot();
			const agents = busy ? [agent({ id: "a1", activity: { state: "busy" } })] : [];
			return { ...view, entities: [...view.entities, ...entities({ agents })] };
		},
		openTimeline: async (
			_agent: string,
			onUpdate: (update: TimelineUpdate, live: boolean) => void
		) => {
			push = (update) => onUpdate(update, false);
			return () => {};
		},
		loadOlder,
	} satisfies DataSource;
	const timeline = openTimeline(source, "a1", { schedule: (flush) => flush() });
	// What the cards that wait on you need from the view around them.
	const row: RowContext = {
		agent: "a1",
		vendor: "claude",
		timeline: timeline.store,
		readOnly: false,
		remote: false,
		answer: async () => ({ status: "ok", data: { status: "done" } }),
		subAgentsShown: false,
		toggleSubAgents: () => {},
	};
	let counted = () => {};
	const list = (covered: Covered) => (
		<Profiler id="list" onRender={() => counted()}>
			<ServicesProvider source={source}>
				<RowProvider value={row}>
					<CoveredContext value={covered}>
						<TimelineList
							agent="a1"
							timeline={timeline}
							observed={false}
							startedAt={NOW}
							ended={false}
							endedAt={null}
							onTarget={setTarget}
						/>
					</CoveredContext>
				</RowProvider>
			</ServicesProvider>
		</Profiler>
	);
	const mount = (container?: HTMLElement, covered: Covered = { top: 0, bottom: 0 }) => {
		const shown = render(list(covered), { container });
		return {
			unmount: shown.unmount,
			/** Counts what draws from now on, by component. */
			count: () => {
				const counter = countRenders(shown.container);
				counted = counter.counted;
				return counter.renders;
			},
			/** Has cards float over the list's ends. */
			cover: (covered: Covered) => shown.rerender(list(covered)),
		};
	};
	return { mount, push: (update: TimelineUpdate) => act(() => push(update)), loadOlder };
};

/**
 * Shows a list on a timeline of its own, unmounts it and closes the timeline,
 * as a pane does once its last lease ends. No closure here holds the
 * timeline: in a test build React keeps where each element was made, and
 * with it whatever that function's closures hold.
 */
const showThenClose = async (): Promise<WeakRef<Timeline>> => {
	let push: (update: TimelineUpdate) => void = () => {};
	const source = {
		...mockSource({ tick: false }),
		openTimeline: async (
			_agent: string,
			onUpdate: (update: TimelineUpdate, live: boolean) => void
		) => {
			push = (update) => onUpdate(update, false);
			return () => {};
		},
	} satisfies DataSource;
	const timeline = openTimeline(source, "a1", { schedule: (flush) => flush() });
	const row: RowContext = {
		agent: "a1",
		vendor: "claude",
		timeline: timeline.store,
		readOnly: false,
		remote: false,
		answer: async () => ({ status: "ok", data: { status: "done" } }),
		subAgentsShown: false,
		toggleSubAgents: () => {},
	};
	const { unmount } = render(
		<ServicesProvider source={source}>
			<RowProvider value={row}>
				<TimelineList
					agent="a1"
					timeline={timeline}
					observed={false}
					startedAt={NOW}
					ended={false}
					endedAt={null}
				/>
			</RowProvider>
		</ServicesProvider>
	);
	await act(async () => {});
	act(() => push(reset(20, false)));
	unmount();
	timeline.close();
	return new WeakRef(timeline);
};

// Lets the virtualizer finish a scroll it is still checking, a few frames on.
const settle = () => act(() => new Promise<void>((done) => setTimeout(done, 120)));

const atEnd = (scroller: HTMLElement) =>
	scroller.scrollTop > 0 && scroller.scrollTop === scroller.scrollHeight - scroller.clientHeight;

// Opens a long conversation the way the app does: the list mounts first, and
// the items arrive after.
const showList = async (hasOlder = false, container?: HTMLElement) => {
	const { mount, push, loadOlder } = openList();
	const { cover } = mount(container);
	// Let the source open, then send the newest page.
	await act(async () => {});
	push(reset(200, hasOlder));
	const scroller = screen.getByRole("region", { name: "Conversation" });
	await waitFor(() => expect(atEnd(scroller)).toBe(true));
	return { scroller, push, loadOlder, cover };
};

const scrollUp = (scroller: HTMLElement, by: number) =>
	act(() => {
		fireEvent.wheel(scroller, { deltaY: -by });
		scroller.scrollTop -= by;
		fireEvent.scroll(scroller);
	});

const scrollDown = (scroller: HTMLElement, by: number) =>
	act(() => {
		fireEvent.wheel(scroller, { deltaY: by });
		scroller.scrollTop += by;
		fireEvent.scroll(scroller);
	});

// What dockview does to the pane of a background tab: it takes it out of the
// page, and the browser forgets how far it was scrolled.
const hide = (scroller: HTMLElement) =>
	act(() => {
		height = 0;
		scroller.scrollTop = 0;
		resized(scroller);
	});

const showAgain = (scroller: HTMLElement) =>
	act(() => {
		height = 600;
		resized(scroller);
	});

// A scroll nobody asked for here: the list moved, with no wheel or key behind it.
const moves = (scroller: HTMLElement, by: number) =>
	act(() => {
		scroller.scrollTop -= by;
		fireEvent.scroll(scroller);
	});

// The list loses rows, and the browser takes the view back to its new end.
const getsShorter = (scroller: HTMLElement, push: (update: TimelineUpdate) => void) => {
	push(reset(190, false, 2));
	act(() => {
		const max = scroller.scrollHeight - scroller.clientHeight;
		if (scroller.scrollTop <= max) return;
		scroller.scrollTop = max;
		fireEvent.scroll(scroller);
	});
};

const click = (element: Element) => {
	fireEvent.pointerDown(element);
	fireEvent.pointerUp(element);
	fireEvent.click(element);
};

const askFirst = () =>
	timelineItem(
		{
			kind: "approval",
			attention: "att-1",
			approval_kind: "command",
			title: "Run `pnpm install`",
			detail: null,
			cwd: null,
			options: [{ id: "allow_once", label: "Allow once" }],
			decided: null,
		},
		{ id: "ask", ordinal: 1200, status: "waiting" }
	);

const following = () => screen.queryByRole("button", { name: "Jump to latest" }) === null;

// Where the list put a row, from its start.
const topOf = (row: HTMLElement) => Number.parseFloat(row.style.top);

// Rows that cover some of the window.
const rowsInView = (scroller: HTMLElement) =>
	[...scroller.querySelectorAll<HTMLElement>("[data-index]")].filter(
		(row) => topOf(row) < scroller.scrollTop + height && topOf(row) + ROW > scroller.scrollTop
	);

describe("timeline list", () => {
	it("is back where you left it when its pane shows again", async () => {
		const { scroller } = await showList();
		scrollUp(scroller, 3000);
		const place = scroller.scrollTop;
		expect(rowsInView(scroller)).not.toHaveLength(0);

		hide(scroller);
		showAgain(scroller);

		expect(scroller.scrollTop).toBe(place);
		expect(rowsInView(scroller)).not.toHaveLength(0);
		expect(screen.getByRole("button", { name: "Jump to latest" })).toBeInTheDocument();
	});

	it("is back where you left it when its pane hides right after a scroll", async () => {
		const { scroller } = await showList();
		scrollUp(scroller, 3000);
		const place = scroller.scrollTop;

		hide(scroller);
		// Past the moment the virtualizer reads where the scroll came to rest.
		await act(() => new Promise<void>((done) => setTimeout(done, 200)));
		showAgain(scroller);

		expect(scroller.scrollTop).toBe(place);
		expect(rowsInView(scroller)).not.toHaveLength(0);
	});

	it("keeps your place above where the agent is taken back, and calls nothing there new", async () => {
		const { scroller, push } = await showList(true);
		push({
			type: "older",
			items: Array.from({ length: 200 }, (_, n) => say(800 + n)),
			has_older: true,
		});
		await settle();
		scrollUp(scroller, 25_000);
		await settle();
		const place = scroller.scrollTop;
		const shown = () => rowsInView(scroller).map((row) => [row.textContent, row.style.top]);
		const before = shown();
		expect(before[0]?.[0]).toMatch(/Message 9/);

		// It goes back to message 1150, so maxd sends the 200 before it anew.
		const kept = Array.from({ length: 199 }, (_, n) => ({
			...say(951 + n),
			ordinal: 5000 + n,
		}));
		const line = timelineItem(wentBack("copy"), { id: "line", ordinal: 5199 });
		push({ type: "reset", seq: 2, items: [...kept, line], has_older: true });
		await settle();

		expect(scroller.scrollTop).toBe(place);
		expect(shown()).toEqual(before);
		// What you saw last is gone, so the pill counts none of the rows left.
		expect(screen.getByRole("button", { name: "Jump to latest" })).toBeInTheDocument();
	});

	it("is back at the end when its pane shows again while following", async () => {
		const { scroller } = await showList();

		hide(scroller);
		showAgain(scroller);

		expect(scroller.scrollTop).toBe(scroller.scrollHeight - scroller.clientHeight);
		expect(rowsInView(scroller)).not.toHaveLength(0);
	});

	it("is back where you left it when its pane is taken out and put straight back", async () => {
		// dockview's box for a pane's content, in its group's content box.
		const box = document.body.appendChild(document.createElement("div"));
		const part = box.appendChild(document.createElement("div"));
		part.className = "dv-react-part";
		const { scroller } = await showList(false, part);
		scrollUp(scroller, 3000);
		const place = scroller.scrollTop;

		// What a click on the pane's tab does, which no resize shows: the
		// browser forgets how far the list was scrolled.
		await act(async () => {
			part.remove();
			box.appendChild(part);
			scroller.scrollTop = 0;
			await new Promise((done) => requestAnimationFrame(done));
		});

		expect(scroller.scrollTop).toBe(place);
		expect(rowsInView(scroller)).not.toHaveLength(0);
		box.remove();
	});

	it("is back where you left it when it mounts again on the same timeline", async () => {
		const { mount, push } = openList();
		const first = mount();
		await act(async () => {});
		push(reset(200, false));
		const before = screen.getByRole("region", { name: "Conversation" });
		await waitFor(() => expect(atEnd(before)).toBe(true));
		scrollUp(before, 3000);
		const place = before.scrollTop;

		first.unmount();
		mount();

		const scroller = screen.getByRole("region", { name: "Conversation" });
		await waitFor(() => expect(scroller.scrollTop).toBe(place));
		expect(screen.getByRole("button", { name: "Jump to latest" })).toBeInTheDocument();
	});

	it("lets a closed timeline go, with the place it kept", async () => {
		const gone = await showThenClose();
		cleanup();
		// The first try shares the task that made the WeakRef, which keeps the
		// timeline till the task ends. Later tries are tasks of their own, past
		// the timers the list left behind. A try checks a boolean, as a failed
		// one keeps its error and the error would keep the timeline.
		await vi.waitFor(
			() => {
				collectGarbage();
				expect(gone.deref() === undefined, "the closed timeline is still held").toBe(true);
			},
			{ timeout: 2000, interval: 50 }
		);
	});

	it("doesn't load earlier items while its pane is hidden", async () => {
		const { scroller, push, loadOlder } = await showList(true);
		scrollUp(scroller, 3000);

		hide(scroller);
		push({ type: "events", seq: 2, events: [{ type: "upsert", item: say(1200) }] });
		expect(loadOlder).not.toHaveBeenCalled();

		showAgain(scroller);
		expect(loadOlder).not.toHaveBeenCalled();
	});

	it("opens at the end when the conversation is already loaded", async () => {
		const { mount, push } = openList();
		// Another pane opened this agent first, so its newest page is here before the list.
		await act(async () => {});
		push(reset(200, false));

		mount();

		const scroller = screen.getByRole("region", { name: "Conversation" });
		await waitFor(() => expect(atEnd(scroller)).toBe(true));
		expect(rowsInView(scroller)).not.toHaveLength(0);
	});

	it("stays at the end when a short list gets shorter", async () => {
		height = 400;
		const { scroller } = await showList();

		await settle();

		// Something above or below the list takes some of its room.
		act(() => {
			height = 250;
			resized(scroller);
		});

		await waitFor(() => expect(atEnd(scroller)).toBe(true));
		expect(rowsInView(scroller)).not.toHaveLength(0);
		expect(screen.queryByRole("button", { name: "Jump to latest" })).not.toBeInTheDocument();
	});

	it("keeps your place when the list gets shorter after you scroll up", async () => {
		const { scroller } = await showList();
		scrollUp(scroller, 3000);
		const place = scroller.scrollTop;

		act(() => {
			height = 400;
			resized(scroller);
		});

		expect(scroller.scrollTop).toBe(place);
		expect(screen.getByRole("button", { name: "Jump to latest" })).toBeInTheDocument();
	});

	it("lets you scroll up from the end a little at a time", async () => {
		const { scroller } = await showList();
		const end = scroller.scrollTop;

		// A trackpad starts a scroll with small steps, each still near the end.
		for (let step = 0; step < 5; step++) scrollUp(scroller, 10);

		expect(scroller.scrollTop).toBe(end - 50);
		expect(screen.getByRole("button", { name: "Jump to latest" })).toBeInTheDocument();
	});

	it("goes to the card waiting on you and focuses it when asked", async () => {
		const { scroller, push } = await showList();
		push({ type: "events", seq: 2, events: [{ type: "upsert", item: askFirst() }] });
		scrollUp(scroller, 3000);

		act(() => askForRequest("a1", "att-1"));

		const card = await screen.findByRole("region", { name: "Permission request" });
		await waitFor(() => expect(card).toHaveFocus());
	});

	it("follows again once you scroll back down near the end", async () => {
		const { scroller, push } = await showList();
		scrollUp(scroller, 3000);

		scrollDown(scroller, 3000 - 20);
		expect(screen.queryByRole("button", { name: "Jump to latest" })).not.toBeInTheDocument();

		push({ type: "events", seq: 2, events: [{ type: "upsert", item: say(1200) }] });
		await waitFor(() =>
			expect(scroller.scrollTop).toBe(scroller.scrollHeight - scroller.clientHeight)
		);
	});

	it("keeps following when you answer a card and the list gets shorter", async () => {
		const { scroller, push } = await showList();
		push({ type: "events", seq: 2, events: [{ type: "upsert", item: askFirst() }] });
		const allow = await screen.findByRole("button", { name: /Allow once/ });

		click(allow);
		moves(scroller, 300);

		expect(following()).toBe(true);
	});

	it("doesn't take Space on a button for scrolling", async () => {
		const { scroller, push } = await showList();
		push({ type: "events", seq: 2, events: [{ type: "upsert", item: askFirst() }] });
		const allow = await screen.findByRole("button", { name: /Allow once/ });

		fireEvent.keyDown(allow, { key: " " });
		moves(scroller, 300);

		expect(following()).toBe(true);
	});

	it("keeps following when the list gets shorter just after you scroll down", async () => {
		const { scroller, push } = await showList();

		fireEvent.wheel(scroller, { deltaY: 10 });
		getsShorter(scroller, push);

		expect(following()).toBe(true);
		expect(atEnd(scroller)).toBe(true);
	});

	it("still stops following when you drag the scroll bar up", async () => {
		const { scroller } = await showList();

		fireEvent.pointerDown(scroller);
		moves(scroller, 300);

		expect(following()).toBe(false);
	});

	it("counts a scroll bar let go of outside the list as let go", async () => {
		const { scroller } = await showList();

		fireEvent.pointerDown(scroller);
		fireEvent.pointerUp(document.body);
		// Past the moment a scroll still counts as yours.
		await act(() => new Promise<void>((done) => setTimeout(done, 300)));
		moves(scroller, 300);

		expect(following()).toBe(true);
	});

	it("still stops following on a step of one pixel up from the end", async () => {
		const { scroller } = await showList();

		scrollUp(scroller, 1);

		expect(following()).toBe(false);
	});
});

const ask = (id: string, ordinal: number, text: string): TimelineItem =>
	timelineItem(
		{ kind: "user_message", text, attachments: [], delivery: "sent" },
		{ id, ordinal }
	);

// A long conversation with a prompt every `every` rows, from the first.
const withPrompts = (every: number, hasOlder = false, count = 200): TimelineUpdate => ({
	type: "reset",
	seq: 1,
	items: Array.from({ length: count }, (_, n) =>
		n % every === 0 ? ask(`p${n}`, 1000 + n, `Prompt ${n / every + 1}\nmore`) : say(1000 + n)
	),
	has_older: hasOlder,
});

const showPrompts = async (every: number, hasOlder = false) => {
	const { mount, push } = openList();
	mount();
	await act(async () => {});
	push(withPrompts(every, hasOlder));
	const scroller = screen.getByRole("region", { name: "Conversation" });
	await waitFor(() => expect(atEnd(scroller)).toBe(true));
	return scroller;
};

// Where a row starts: the padding, the row above the items, then the rows before it.
const rowTop = (row: number) => 18 + ROW * (row + 1);

// The prompt row that starts last above a place, a prompt every 20 rows.
const promptAbove = (top: number) => {
	let row = 0;
	while (rowTop(row + 20) < top - 8) row += 20;
	return row;
};

describe("cards that float over the list's ends", () => {
	// How far a message sits from the top of the window.
	const placeOf = (scroller: HTMLElement, text: string) => {
		const row = rowsInView(scroller).find((each) => each.textContent.includes(text));
		return row ? topOf(row) - scroller.scrollTop : null;
	};
	const lastRow = "Message 1199";

	it("keeps the last message clear of them, and stays at the end as they come and go", async () => {
		const { scroller, cover } = await showList();
		const place = placeOf(scroller, lastRow);

		cover({ top: 0, bottom: 90 });
		expect(atEnd(scroller)).toBe(true);
		expect(placeOf(scroller, lastRow)).toBe(place! - 90);

		cover({ top: 60, bottom: 40 });
		expect(atEnd(scroller)).toBe(true);
		expect(placeOf(scroller, lastRow)).toBe(place! - 40);

		cover({ top: 0, bottom: 0 });
		expect(atEnd(scroller)).toBe(true);
		expect(placeOf(scroller, lastRow)).toBe(place);
		expect(following()).toBe(true);
	});

	it("leaves what you read where it is as they come and go", async () => {
		const { scroller, cover } = await showList();
		await settle();
		scrollUp(scroller, 3000);
		await settle();
		const text = rowsInView(scroller)[3]!.textContent;
		const place = placeOf(scroller, text);

		cover({ top: 80, bottom: 90 });
		await settle();
		expect(placeOf(scroller, text)).toBe(place);

		cover({ top: 0, bottom: 90 });
		await settle();
		expect(placeOf(scroller, text)).toBe(place);
		expect(following()).toBe(false);
	});

	it("moves the first message out from under one that comes while you're at the top", async () => {
		const { scroller, cover } = await showList();
		await settle();
		scrollUp(scroller, scroller.scrollTop);
		await settle();
		expect(scroller.scrollTop).toBe(0);
		const place = placeOf(scroller, "Message 1000");

		cover({ top: 80, bottom: 0 });
		await settle();
		expect(scroller.scrollTop).toBe(0);
		expect(placeOf(scroller, "Message 1000")).toBe(place! + 80);
	});

	it("is back at what you read when it mounts again with other cards over it", async () => {
		const { mount, push } = openList();
		const first = mount(undefined, { top: 80, bottom: 0 });
		await act(async () => {});
		push(reset(200, false));
		const before = screen.getByRole("region", { name: "Conversation" });
		await waitFor(() => expect(atEnd(before)).toBe(true));
		await settle();
		scrollUp(before, 3000);
		await settle();
		const text = rowsInView(before)[3]!.textContent;
		const place = placeOf(before, text);
		first.unmount();

		mount();
		const after = screen.getByRole("region", { name: "Conversation" });
		await settle();
		// The card is gone, and the line you read is where it was.
		expect(placeOf(after, text)).toBe(place);
	});

	it("puts a prompt you step to under them, not behind", async () => {
		const { mount, push } = openList();
		mount(undefined, { top: 80, bottom: 0 });
		await act(async () => {});
		push(withPrompts(20));
		const scroller = screen.getByRole("region", { name: "Conversation" });
		await waitFor(() => expect(atEnd(scroller)).toBe(true));

		fireEvent.keyDown(scroller, { key: "ArrowUp", altKey: true });
		await waitFor(() => expect(placeOf(scroller, "Prompt 10")).toBe(80));
		// The step after goes on from there, to the prompt before it.
		fireEvent.keyDown(scroller, { key: "ArrowUp", altKey: true });
		await waitFor(() => expect(placeOf(scroller, "Prompt 9")).toBe(80));
	});
});

describe("prompt steps", () => {
	it("steps to the prompt before the view's top from the pill and lights it", async () => {
		const scroller = await showPrompts(20);
		scrollUp(scroller, 3000);
		const rail = screen.getByRole("navigation", { name: "Your prompts" });
		expect(rail.querySelectorAll("[aria-current]")).toHaveLength(1);

		const row = promptAbove(scroller.scrollTop);

		const pill = screen.getAllByRole("button", { name: "Earlier prompt" }).at(-1)!;
		act(() => pill.click());
		await waitFor(() => expect(scroller.scrollTop).toBe(rowTop(row)));
		await waitFor(() =>
			expect(scroller.querySelector(`[data-quote-item='p${row}']`)).toHaveAttribute(
				"data-quote-flash"
			)
		);
		expect(screen.getByText(`${row / 20 + 1} / 10`)).toBeInTheDocument();
	});

	it("takes Option+Up and Option+Down, and goes to the latest past the last prompt", async () => {
		const scroller = await showPrompts(20);
		scrollUp(scroller, 5000);
		const row = promptAbove(scroller.scrollTop);
		fireEvent.keyDown(scroller, { key: "ArrowUp", altKey: true });
		await waitFor(() => expect(scroller.scrollTop).toBe(rowTop(row)));
		// The last prompt is row 180, of 200.
		for (let next = row + 20; next <= 180; next += 20) {
			fireEvent.keyDown(scroller, { key: "ArrowDown", altKey: true });
			await waitFor(() => expect(scroller.scrollTop).toBe(rowTop(next)));
		}
		fireEvent.keyDown(scroller, { key: "ArrowDown", altKey: true });
		await waitFor(() => expect(atEnd(scroller)).toBe(true));
		await waitFor(() => expect(following()).toBe(true));
	});

	it("shows the steps while older pages may hold a prompt, without a count", async () => {
		const scroller = await showPrompts(1000, true);
		scrollUp(scroller, 3000);
		const rail = screen.getByRole("navigation", { name: "Your prompts" });
		expect(within(rail).getByRole("button", { name: "Prompt 1" })).toBeInTheDocument();
		expect(screen.getAllByRole("button", { name: "Earlier prompt" })).toHaveLength(2);
		expect(screen.queryByText(/^\d+ \/ \d+$/)).toBeNull();
	});

	it("loads older pages until one has a prompt, and lights it", async () => {
		const { scroller, push, loadOlder } = await showList(true);
		scrollUp(scroller, 3000);
		expect(screen.getByRole("navigation", { name: "Your prompts" })).toBeInTheDocument();

		const pill = screen.getAllByRole("button", { name: "Earlier prompt" }).at(-1)!;
		act(() => pill.click());
		await waitFor(() => expect(loadOlder).toHaveBeenCalledTimes(1));
		push({
			type: "older",
			items: Array.from({ length: 10 }, (_, n) => say(990 + n)),
			has_older: true,
		});
		await waitFor(() => expect(loadOlder).toHaveBeenCalledTimes(2));
		push({
			type: "older",
			items: Array.from({ length: 10 }, (_, n) =>
				n === 5 ? ask("p985", 985, "Prompt 1") : say(980 + n)
			),
			has_older: true,
		});

		await waitFor(() => expect(scroller.scrollTop).toBe(rowTop(5)));
		await waitFor(() =>
			expect(scroller.querySelector("[data-quote-item='p985']")).toHaveAttribute(
				"data-quote-flash"
			)
		);
	});

	it("leaves the rail and the pill's arrows out with fewer than two prompts", async () => {
		const scroller = await showPrompts(1000);
		scrollUp(scroller, 3000);
		expect(screen.getByRole("button", { name: "Jump to latest" })).toBeInTheDocument();
		expect(screen.queryByRole("navigation", { name: "Your prompts" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Earlier prompt" })).toBeNull();
	});
});

describe("a finished turn's steps", () => {
	// Ten turns of twenty rows: your message, seventeen steps, the answer and
	// how long it took.
	const turn = (n: number, ended = true): TimelineItem[] => {
		const head = { turn: `t${n}` };
		const at = (row: number) => ({ ...head, id: `t${n}-${row}`, ordinal: 1000 + n * 20 + row });
		return [
			timelineItem(
				{
					kind: "user_message",
					text: `Prompt ${n}`,
					attachments: [],
					refs: [],
					delivery: "sent",
				},
				at(0)
			),
			...Array.from({ length: 17 }, (_, i) =>
				timelineItem(
					{ kind: "search", query: `query ${n}-${i + 1}`, scope: null, matches: 1 },
					at(i + 1)
				)
			),
			timelineItem(
				{ kind: "assistant_message", text: `Answer ${n}`, streaming: false },
				at(18)
			),
			...(ended
				? [
						timelineItem(
							{
								kind: "turn_summary",
								duration_ms: 360_000,
								context_tokens: 64_000,
							},
							at(19)
						),
					]
				: []),
		];
	};
	const TURNS = Array.from({ length: 10 }, (_, n) => n);

	const showTurns = async (items: TimelineItem[]) => {
		localStorage.setItem(STEPS_KEY, "messages");
		const { mount, push } = openList(true);
		mount();
		await act(async () => {});
		push({ type: "reset", seq: 1, items, has_older: false });
		const scroller = screen.getByRole("region", { name: "Conversation" });
		await waitFor(() => expect(atEnd(scroller)).toBe(true));
		return { scroller, push };
	};
	const folds = () => screen.getAllByRole("button", { name: /^Worked for 6 min · 17 steps/ });
	const lineTop = (line: Element) => topOf(line.closest<HTMLElement>("[data-index]")!);

	afterEach(() => localStorage.clear());

	it("fold into one line, which a click opens in place and closes again", async () => {
		const { scroller } = await showTurns(TURNS.flatMap((n) => turn(n)));
		// Your message, the line, the answer and its end, for each turn.
		expect(scroller.scrollHeight).toBeLessThan(5 * 10 * ROW);
		expect(screen.queryByText("query 9-1")).toBeNull();
		expect(screen.getByText("Answer 9")).toBeInTheDocument();
		// The line says how long, so the end of the turn doesn't too.
		expect(screen.getAllByText("64k tokens of context").length).toBeGreaterThan(0);

		const line = folds().at(-1)!;
		expect(line).toHaveAttribute("aria-expanded", "false");
		const place = lineTop(line) - scroller.scrollTop;
		fireEvent.click(line);
		await settle();
		expect(folds().at(-1)).toHaveAttribute("aria-expanded", "true");
		expect(screen.getByText("query 9-1")).toBeInTheDocument();
		expect(lineTop(folds().at(-1)!) - scroller.scrollTop).toBe(place);

		fireEvent.click(folds().at(-1)!);
		await settle();
		expect(screen.queryByText("query 9-1")).toBeNull();
	});

	it("open for a jump to one of them", async () => {
		const { scroller } = await showTurns(TURNS.flatMap((n) => turn(n)));
		const missed = vi.fn();
		const found = await new Promise<HTMLElement>((shown) => {
			seekItem(target!, "t4-9", shown, missed);
		});
		expect(found).toHaveTextContent("query 4-9");
		expect(scroller.contains(found)).toBe(true);
		expect(missed).not.toHaveBeenCalled();
		// Only the turn it's in is open.
		expect(folds().filter((fold) => fold.ariaExpanded === "true")).toHaveLength(1);
	});

	it("keep the end in view as they fold", async () => {
		const { scroller, push } = await showTurns([
			...TURNS.slice(0, 9).flatMap((n) => turn(n)),
			...turn(9, false),
		]);
		expect(screen.getByText("query 9-17")).toBeInTheDocument();
		push({
			type: "events",
			seq: 2,
			events: [{ type: "upsert", item: turn(9).at(-1)! }],
		});
		await settle();
		expect(screen.queryByText("query 9-17")).toBeNull();
		expect(screen.getByText("Answer 9")).toBeInTheDocument();
		expect(atEnd(scroller)).toBe(true);
		expect(following()).toBe(true);
	});

	it("wait to fold until you're back at the end while you read them", async () => {
		const { scroller, push } = await showTurns([
			...TURNS.slice(0, 9).flatMap((n) => turn(n)),
			...turn(9, false),
		]);
		scrollUp(scroller, 500);
		const place = scroller.scrollTop;
		const before = rowsInView(scroller).map((row) => row.textContent);
		push({
			type: "events",
			seq: 2,
			events: [{ type: "upsert", item: turn(9).at(-1)! }],
		});
		await settle();
		expect(scroller.scrollTop).toBe(place);
		expect(rowsInView(scroller).map((row) => row.textContent)).toEqual(before);

		fireEvent.click(screen.getByRole("button", { name: /new item|Jump to latest/ }));
		await waitFor(() => expect(screen.queryByText("query 9-17")).toBeNull());
		await settle();
		expect(atEnd(scroller)).toBe(true);
	});
});

describe("a running command's output", () => {
	it("redraws its own row and nothing else in the list", async () => {
		const { mount, push } = openList(true);
		const list = mount();
		await act(async () => {});
		const command = timelineItem(
			{
				kind: "command",
				command: "make",
				cwd: null,
				exit_code: null,
				output: "one\n",
				output_truncated: false,
				background: false,
			},
			{ id: "c", ordinal: 5000, status: "running", started_at: NOW, completed_at: null }
		);
		push(reset(20, false));
		push({ type: "events", seq: 2, events: [{ type: "upsert", item: command }] });
		// The list draws once more a moment after it scrolled.
		await settle();
		await settle();
		const log = screen.getByRole("log", { name: "Output" });

		const renders = list.count();
		for (let seq = 3; seq < 13; seq++)
			push({
				type: "events",
				seq,
				events: [{ type: "append", id: "c", field: "output", text: `line ${seq}\n` }],
			});
		await settle();
		expect(log.textContent).toContain("line 12");
		expect(renders.byName.get("RowView")).toBe(10);
		expect(renders.byName.get("CommandRow")).toBe(10);
		expect(renders.byName.get("LiveOutput")).toBe(10);
		for (const name of ["TimelineListView", "AssistantMessage", "PromptRail"])
			expect(renders.byName.get(name) ?? 0, name).toBe(0);
	});
});
