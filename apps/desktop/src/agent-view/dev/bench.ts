// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The agent view benchmark. With eight views open and the lead agent
// streaming, it times every animation frame through a few phases: sitting
// still, scrolling up through the 10,000 item history, scrolling every view
// at once, jumping around the history, and resizing the views, once at their
// ends and once scrolled up. It logs p50, p95 and dropped frames for each
// phase, and posts them to `?report=` when that's set. The resize phases run
// again checked, counting the frames that showed rows out of place, a blank
// stretch, a view that follows its end away from it, or panes that don't
// fill the space they lie in.

import { LONG_HISTORY } from "@maxhq/shared/data/mock-timeline";

/** Frame times for one phase, in milliseconds. */
export type BenchResult = {
	readonly phase: string;
	readonly frames: number;
	readonly p50: number;
	readonly p95: number;
	readonly p99: number;
	readonly max: number;
	/** Frames that took more than one and a half intervals. */
	readonly long: number;
	/** Intervals that passed without a frame. */
	readonly dropped: number;
	/** In the phases that watch what frames show, the frames that showed something wrong. */
	readonly stale?: number;
	/** Frames with rows that overlapped or left a gap between them. */
	readonly misplaced?: number;
	/** Frames where part of a view had no row in it. */
	readonly blank?: number;
	/** Frames where a view that follows its end didn't show it. */
	readonly offEnd?: number;
	/** Frames where the panes didn't fill the space they lie in. */
	readonly paneLag?: number;
};

const VIEWS = 8;
const WARM_UP_MS = 1500;

// Browsers report this when work a resize observer causes waits for the
// next frame. The virtualizer measures rows that way, so it's expected.
const HARMLESS = /ResizeObserver loop/;

const frame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const scrollerIn = (agent: string) =>
	document.querySelector<HTMLElement>(`[data-agent="${agent}"] [role="region"]`);

const scrollers = () => [...document.querySelectorAll<HTMLElement>('[data-agent] [role="region"]')];

// Where the preview lays its views out.
const areaOf = () => document.querySelector<HTMLElement>("[data-bench-area]");

/** What a painted frame showed that it shouldn't have. */
type Seen = {
	readonly misplaced: boolean;
	readonly blank: boolean;
	readonly offEnd: boolean;
	readonly paneLag: boolean;
};

const NOTHING_SEEN: Seen = { misplaced: false, blank: false, offEnd: false, paneLag: false };

// The list's own padding above its first row and below its last.
const PAD_START = 18;
const PAD_END = 12;
// Layout rounds edges to fractions of a pixel.
const SLACK = 1.5;

// How far the panes stop short of their area's right and bottom edges.
const paneInset = (area: HTMLElement) => {
	const box = area.getBoundingClientRect();
	let right = 0;
	let bottom = 0;
	for (const pane of area.querySelectorAll("[data-agent]")) {
		const rect = pane.getBoundingClientRect();
		right = Math.max(right, rect.right);
		bottom = Math.max(bottom, rect.bottom);
	}
	return { right: box.right - right, bottom: box.bottom - bottom };
};

// Whether one view's rows cover it, sit edge to edge, and show its end when it follows.
const checkView = (scroller: HTMLElement, follows: boolean) => {
	const view = scroller.getBoundingClientRect();
	const list = scroller.firstElementChild;
	if (view.height === 0 || !list) return NOTHING_SEEN;
	const box = list.getBoundingClientRect();
	const rows = [...list.children]
		.map((el) => ({
			index: Number(el.getAttribute("data-index")),
			rect: el.getBoundingClientRect(),
		}))
		.sort((a, b) => a.index - b.index);
	const first = rows[0];
	const last = rows.at(-1);
	if (!first || !last) return { ...NOTHING_SEEN, blank: true };
	let misplaced = false;
	for (let n = 1; n < rows.length; n++) {
		const above = rows[n - 1];
		const below = rows[n];
		if (!above || !below) continue;
		const from = Math.min(above.rect.bottom, below.rect.top);
		const to = Math.max(above.rect.bottom, below.rect.top);
		if (to < view.top || from > view.bottom) continue;
		if (below.index !== above.index + 1 || to - from > SLACK) misplaced = true;
	}
	const top = first.index === 0 ? Math.max(view.top, box.top + PAD_START) : view.top;
	const bottom = Math.min(view.bottom, box.bottom - PAD_END);
	return {
		misplaced,
		blank: first.rect.top > top + SLACK || last.rect.bottom < bottom - SLACK,
		offEnd:
			follows &&
			box.height > view.height &&
			Math.abs(last.rect.bottom + PAD_END - view.bottom) > SLACK,
		paneLag: false,
	};
};

// Reads the views as they are about to be painted.
const check = (
	following: ReadonlySet<HTMLElement>,
	area: HTMLElement,
	inset: { right: number; bottom: number }
): Seen => {
	const now = paneInset(area);
	let seen: Seen = {
		...NOTHING_SEEN,
		paneLag:
			Math.abs(now.right - inset.right) > SLACK ||
			Math.abs(now.bottom - inset.bottom) > SLACK,
	};
	for (const scroller of scrollers()) {
		const view = checkView(scroller, following.has(scroller));
		seen = {
			misplaced: seen.misplaced || view.misplaced,
			blank: seen.blank || view.blank,
			offEnd: seen.offEnd || view.offEnd,
			paneLag: seen.paneLag,
		};
	}
	return seen;
};

/**
 * Checks each frame once the page has settled for it, after layout and the
 * resize observers, right before paint. A resize observer made last, watching
 * an element deeper than any other, runs after every other observer in each
 * round of them. It changes its element's size each time, so it runs in the
 * next round too, until a round where it ran alone ends them. The browser
 * reports that skipped round as a loop error, which the benchmark ignores,
 * and runs it first thing the next frame.
 */
const watchFrames = (following: ReadonlySet<HTMLElement>, area: HTMLElement) => {
	const holder = document.createElement("div");
	holder.style.cssText =
		"position:fixed;left:0;top:0;width:2px;height:2px;overflow:hidden;opacity:0;pointer-events:none;contain:strict";
	let deepest = holder;
	for (let n = 0; n < 400; n++) deepest = deepest.appendChild(document.createElement("div"));
	// It starts narrower than the holder, so the first toggle changes its size too.
	deepest.style.cssText = "width:1px;height:1px";
	document.body.append(holder);
	const inset = paneInset(area);
	let seen: Seen | null = null;
	let wide = false;
	const observer = new ResizeObserver(() => {
		seen = check(following, area, inset);
		wide = !wide;
		deepest.style.width = wide ? "2px" : "1px";
	});
	observer.observe(deepest);
	return {
		/** What the last frame showed, and starts on the next one. */
		take: () => {
			const last = seen;
			seen = null;
			return last;
		},
		stop: () => {
			observer.disconnect();
			holder.remove();
		},
	};
};

type Watcher = ReturnType<typeof watchFrames>;

// Waits until every view shows rows.
const ready = async () => {
	const until = performance.now() + 20_000;
	while (performance.now() < until) {
		const all = scrollers();
		if (all.length >= VIEWS && all.every((el) => el.querySelector("[data-index]"))) return;
		await delay(100);
	}
	throw new Error("The views didn't open in time.");
};

type Recording = { readonly times: readonly number[]; readonly seen: readonly Seen[] };

// Times each frame for `ms`, calling `step` before every one, and with a
// watcher, keeps what each frame showed.
const record = async (
	ms: number,
	step?: (n: number) => void,
	watcher?: Watcher
): Promise<Recording> => {
	const times: number[] = [];
	const seen: Seen[] = [];
	let last = await frame();
	watcher?.take();
	const end = last + ms;
	for (let n = 0; last < end; n++) {
		step?.(n);
		const now = await frame();
		if (watcher) seen.push(watcher.take() ?? NOTHING_SEEN);
		times.push(now - last);
		last = now;
	}
	return { times, seen };
};

const percentile = (sorted: readonly number[], p: number) =>
	sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))] ?? 0;

// The display's frame interval, from the typical frame. Short frames don't
// tell it: a browser can run one early to catch up after a slow one.
const intervalOf = (times: readonly number[]) => {
	const typical = percentile(
		[...times].sort((a, b) => a - b),
		0.5
	);
	const rates = [1000 / 120, 1000 / 90, 1000 / 60, 1000 / 30];
	return rates.reduce((best, rate) =>
		Math.abs(rate - typical) < Math.abs(best - typical) ? rate : best
	);
};

const summarize = (phase: string, { times, seen }: Recording, interval: number): BenchResult => {
	const sorted = [...times].sort((a, b) => a - b);
	const count = (wrong: (s: Seen) => boolean) => seen.filter(wrong).length;
	const watched = seen.length > 0 && {
		stale: count((s) => s.misplaced || s.blank || s.offEnd || s.paneLag),
		misplaced: count((s) => s.misplaced),
		blank: count((s) => s.blank),
		offEnd: count((s) => s.offEnd),
		paneLag: count((s) => s.paneLag),
	};
	return {
		...watched,
		phase,
		frames: times.length,
		p50: percentile(sorted, 0.5),
		p95: percentile(sorted, 0.95),
		p99: percentile(sorted, 0.99),
		max: sorted[sorted.length - 1] ?? 0,
		long: times.filter((t) => t > interval * 1.5).length,
		dropped: times.reduce((sum, t) => sum + Math.max(0, Math.round(t / interval) - 1), 0),
	};
};

// Scrolls the way a wheel does, so the view stops following.
const wheel = (el: HTMLElement, dy: number) => {
	el.dispatchEvent(new WheelEvent("wheel", { deltaY: dy, bubbles: true }));
	el.scrollTop += dy;
};

const send = async (report: string | null, body: unknown) => {
	if (!report) return;
	await fetch(report, { method: "POST", body: JSON.stringify(body) }).catch(console.error);
};

/** Sends errors on the page to `report` too, since a webview's console is hard to reach. */
export const reportErrors = (report: string | null) => {
	window.addEventListener("error", (event) => {
		if (!HARMLESS.test(event.message)) void send(report, { error: event.message });
	});
	window.addEventListener(
		"unhandledrejection",
		(event) => void send(report, { error: String(event.reason) })
	);
};

type Phase = {
	readonly name: string;
	readonly ms: number;
	readonly step?: (n: number) => void;
	/** Gets the views ready, and gives the ones that follow their ends. */
	readonly before?: () => Promise<readonly HTMLElement[]>;
	/** Checks what each frame shows. */
	readonly watch?: boolean;
};

const atEnd = (el: HTMLElement) => el.scrollHeight - el.clientHeight - el.scrollTop <= 2;

// Narrows and shortens the views and widens them back, the way dragging a
// window's corner does: by up to 45% across and 30% down, every two seconds.
const resizing = () => {
	const area = areaOf();
	const room = area?.parentElement?.getBoundingClientRect();
	return (n: number) => {
		if (!area || !room) return;
		const t = (n % 120) / 120;
		const k = t < 0.5 ? t * 2 : 2 - t * 2;
		area.style.width = `${Math.round(room.width * (1 - 0.45 * k))}px`;
		area.style.height = `${Math.round(room.height * (1 - 0.3 * k))}px`;
	};
};

// Checking what a frame shows takes time of its own, so each resize runs
// twice: timed, then checked.
const resizePhases = (all: readonly HTMLElement[]): Phase[] => {
	const atTheEnds = async () => {
		for (const el of all) el.scrollTop = el.scrollHeight;
		await delay(800);
		return all.filter(atEnd);
	};
	const scrolledUp = async () => {
		for (const el of all) wheel(el, -1500);
		await delay(800);
		return all.filter(atEnd);
	};
	const step = resizing();
	return [
		{ name: "Resizing at the ends", ms: 5000, step, before: atTheEnds },
		{ name: "Resizing scrolled up", ms: 5000, step, before: scrolledUp },
		{ name: "Resizing at the ends, checked", ms: 5000, step, before: atTheEnds, watch: true },
		{ name: "Resizing scrolled up, checked", ms: 5000, step, before: scrolledUp, watch: true },
	];
};

const phasesFor = (history: HTMLElement, all: readonly HTMLElement[]): Phase[] => [
	{ name: "Streaming, still", ms: 5000 },
	{ name: "Scrolling up the history", ms: 10_000, step: () => wheel(history, -60) },
	{
		name: "Scrolling all eight",
		ms: 6000,
		step: (n) => {
			const dy = Math.floor(n / 30) % 2 === 0 ? -40 : 40;
			for (const el of all) wheel(el, dy);
		},
	},
	{
		name: "Jumping in the history",
		ms: 4000,
		step: (n) => {
			if (n % 10 !== 0) return;
			history.dispatchEvent(new WheelEvent("wheel", { deltaY: -1, bubbles: true }));
			history.scrollTop = Math.random() * (history.scrollHeight - history.clientHeight);
		},
	},
	...resizePhases(all),
];

const bench = async (
	report: string | null,
	runs: number,
	only: string | null
): Promise<BenchResult[]> => {
	await ready();
	const warm = await record(WARM_UP_MS);
	const interval = intervalOf(warm.times);

	const history = scrollerIn(LONG_HISTORY);
	if (!history) throw new Error("The long history isn't open.");
	const all = scrollers();

	const results: BenchResult[] = [];
	for (let run = 1; run <= runs; run++) {
		if (run > 1) {
			for (const el of all) el.scrollTop = el.scrollHeight;
			await delay(500);
		}
		const phases = phasesFor(history, all).filter(
			(phase) => !only || phase.name.toLowerCase().includes(only.toLowerCase())
		);
		for (const { name, ms, step, before, watch } of phases) {
			const phase = runs > 1 ? `${name}, run ${run}` : name;
			const following = new Set(await before?.());
			const area = areaOf();
			const watcher = watch && area ? watchFrames(following, area) : undefined;
			const recording = await record(ms, step, watcher);
			watcher?.stop();
			if (area) area.style.width = area.style.height = "";
			results.push(summarize(phase, recording, interval));
			await delay(300);
		}
	}

	const out = {
		interval,
		views: all.length,
		historyRows: history.querySelectorAll("[data-index]").length,
		// Code blocks on screen, and how many of them Shiki colored.
		codeBlocks: document.querySelectorAll("pre > code").length,
		highlighted: document.querySelectorAll("pre > code:has(span[style*='color'])").length,
		userAgent: navigator.userAgent,
		results,
	};
	console.table(results);
	console.info("Bench frame interval", interval.toFixed(2), "ms");
	(window as { benchResult?: typeof out }).benchResult = out;
	await send(report, out);
	return results;
};

let running: Promise<BenchResult[]> | null = null;

/**
 * Runs the benchmark `runs` times on the open views and gives one result
 * per phase and run, only for the phases whose names hold `only` when
 * that's set. A page runs it once, however often this is called.
 */
export const runBench = (
	report: string | null,
	runs = 1,
	only: string | null = null
): Promise<BenchResult[]> => {
	running ??= bench(report, runs, only).catch(async (error: unknown) => {
		console.error(error);
		await send(report, { error: String(error) });
		return [];
	});
	return running;
};
