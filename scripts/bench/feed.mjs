// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Looks whether a conversation jumps, on the heavy day of sample data and with
// a picture in every long answer that loads after its row shows. Each painted
// frame it reads where the rows are, and counts the frames that moved them
// another way than they should: while a reply streams at the end, while you
// read further up as it does, and while you scroll up through older pages.
// Build it as scripts/bench/desktop-ui.mjs says, and then, from the root, with
// Playwright's folder in PLAYWRIGHT:
//
//   node scripts/bench/feed.mjs target/bench-ui/new
//   node scripts/bench/feed.mjs target/bench-ui/new target/bench-ui/before
//
//   --browser=chromium   another engine than WebKit

import { argsOf, needBuilds, playwright, serve } from "./browser.mjs";

const { flags, builds } = argsOf();
needBuilds(builds, "node scripts/bench/feed.mjs BUILD [BEFORE] [--browser=chromium]");
const { urls, stop } = await serve(builds, Number(flags.get("port") ?? 1469));

const SCROLLER = '[data-agent-pane="bench-2"] [role="region"]';

/**
 * Watches the painted rows for `ms`, and gives how far each frame moved the
 * first and the last one, and how far it is from the end.
 */
const watch = ({ selector, ms }) =>
	new Promise((resolve) => {
		const box = document.querySelector(selector);
		const { port1, port2 } = new MessageChannel();
		const frames = [];
		const until = performance.now() + ms;
		let before = null;
		const rows = () => {
			const at = box.getBoundingClientRect();
			return new Map(
				[...box.querySelectorAll("[data-index]")]
					.map((row) => [row, row.getBoundingClientRect()])
					.filter(([, row]) => row.bottom > at.top && row.top < at.bottom)
					.map(([row, { top }]) => [row, top])
			);
		};
		// After the frame has painted.
		port1.onmessage = () => {
			const now = rows();
			// The rows that were on the screen before and still are, from the top.
			const moved = [...now]
				.filter(([row]) => before?.has(row))
				.map(([row, top]) => top - before.get(row));
			if (moved.length > 0)
				frames.push({
					by: moved[0],
					last: moved.at(-1),
					end: box.scrollHeight - box.clientHeight - box.scrollTop,
				});
			before = now;
			if (performance.now() > until) return resolve(frames);
			requestAnimationFrame(() => port2.postMessage(null));
		};
		requestAnimationFrame(() => port2.postMessage(null));
	});

/** How far a wheel's step goes. Several can land in one frame. */
const STEP = 60;

const CHECKS = [
	{
		// The end stays in view, so what's there only goes up. It comes back
		// down where a step ends with fewer lines than it showed.
		name: "A reply streams at the end",
		ms: 20_000,
		off: ({ by, end }) => (by > 1 ? by : end > 2 ? end : 0),
	},
	{
		// Shorter than a turn, as the next one starts with a message of yours,
		// which brings the end back.
		name: "You read further up while it streams",
		ms: 4_000,
		up: 1_500,
		off: ({ by }) => by,
	},
	{
		name: "You scroll up through pictures and older pages",
		ms: 15_000,
		up: 200,
		wheel: true,
		query: "&quiet",
		off: ({ by }) => (by < 0 ? by : by - Math.round(by / STEP) * STEP),
	},
];

const browser = await playwright()[flags.get("browser") ?? "webkit"].launch();
const table = {};
for (const { name, ms, up = 0, wheel = false, query = "", off } of CHECKS)
	for (const [n, url] of urls.entries()) {
		const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
		await page.goto(`${url}?pictures${query}`);
		await page.click('[data-agent-row="bench-2"]');
		await page.waitForSelector(`${SCROLLER} [data-index] [data-quote-item]`);
		await page.waitForTimeout(1500);
		if (up > 0) {
			await page.evaluate(
				([selector, by]) => {
					const box = document.querySelector(selector);
					box.dispatchEvent(new WheelEvent("wheel", { deltaY: -by, bubbles: true }));
					box.scrollTop -= by;
				},
				[SCROLLER, up]
			);
			await page.waitForTimeout(500);
		}
		const watched = page.evaluate(watch, { selector: SCROLLER, ms });
		if (wheel) {
			await page.locator(SCROLLER).hover();
			for (const until = Date.now() + ms - 200; Date.now() < until;) {
				await page.mouse.wheel(0, -STEP);
				await page.waitForTimeout(16);
			}
		}
		const frames = await watched;
		const jumps = frames.map(off).filter((px) => Math.abs(px) > 1);
		const pictures = await page.evaluate(() => document.images.length);
		table[`${name}${n > 0 ? ", before" : ""}`] = {
			frames: frames.length,
			jumps: jumps.length,
			"most px": Math.round(Math.max(0, ...jumps.map(Math.abs))),
			"grew on screen": frames.filter(({ by, last }) => Math.abs(by - last) > 1).length,
			scrolled: Math.round(frames.reduce((sum, { by }) => sum + by, 0)),
			pictures,
		};
		await page.close();
	}
console.table(table);
await browser.close();
stop();
