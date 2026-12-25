// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Times the desktop app in a browser on a heavy day of sample data: sixty
// agents on four devices, ten working, and conversations of five thousand
// items (apps/desktop/src/dev/heavy-day.ts). Build it first, from
// apps/desktop:
//
//   pnpm exec vite build --config vite.bench.config.ts --outDir ../../target/bench-ui/new
//
// and then, from the root, with Playwright's folder in PLAYWRIGHT:
//
//   node scripts/bench/desktop-ui.mjs target/bench-ui/new
//   node scripts/bench/desktop-ui.mjs target/bench-ui/new target/bench-ui/before
//
// A second folder is a build to compare with: the runs take turns, so what
// else the machine does slows both alike, and the table shows the medians.
//
//   --browser=webkit   the engine the app ships in on a Mac, chromium otherwise
//   --runs=3           how many times each build runs
//   --only=typing      only the parts with this in their names
//   --cards            with cards over the ends of every conversation, and
//                      --cards=strips to give those strips of their own
//   --renders          counts what React renders, for a build made with
//                      BENCH_PROFILE=1, instead of timing
//   --cpu=<folder>     saves a CPU profile of each part there (Chromium)
//
// Chromium also gives the CPU time the page's main thread took in each part,
// which other work on the machine moves far less than the clock.

import { createReadStream, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";

const flags = new Map();
const builds = [];
for (const arg of process.argv.slice(2)) {
	const flag = /^--([a-z]+)(?:=(.*))?$/.exec(arg);
	if (flag) flags.set(flag[1], flag[2] ?? "");
	else builds.push(path.resolve(arg));
}
if (builds.length === 0 || builds.some((dir) => !existsSync(path.join(dir, "index.html")))) {
	console.error("usage: node scripts/bench/desktop-ui.mjs BUILD [BEFORE] [--browser=webkit] ...");
	process.exit(2);
}
const engine = flags.get("browser") ?? "chromium";
const runs = Number(flags.get("runs") ?? 3);
const only = flags.get("only") ?? "";
const counting = flags.has("renders");
const cards = flags.get("cards");
const profiles = flags.get("cpu");
const PORT = Number(flags.get("port") ?? 1468);

const home = path.resolve(process.env.PLAYWRIGHT ?? "node_modules/playwright-core");
if (!existsSync(path.join(home, "index.js"))) {
	console.error(`Set PLAYWRIGHT to the folder of playwright-core. It isn't in ${home}.`);
	process.exit(2);
}
const playwright = createRequire(path.join(home, "package.json"))("./index.js");

// Both builds come from one port. The name the page asks for tells which.
const HOSTS = ["localhost", "127.0.0.1"];
const TYPES = {
	".html": "text/html",
	".js": "text/javascript",
	".css": "text/css",
	".svg": "image/svg+xml",
	".wasm": "application/wasm",
	".woff2": "font/woff2",
};
const server = createServer((request, response) => {
	const dir = builds[HOSTS.indexOf(request.headers.host.split(":")[0])] ?? builds[0];
	const name = new URL(request.url, "http://localhost").pathname;
	const file = path.join(dir, path.normalize(name === "/" ? "/index.html" : name));
	if (!file.startsWith(dir) || !existsSync(file)) return response.writeHead(404).end();
	response.writeHead(200, {
		"Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream",
	});
	createReadStream(file).pipe(response);
});
await new Promise((resolve) => server.listen(PORT, "127.0.0.1", resolve));

// Runs in the page before the app, so it uses nothing from here.
const inPage = () => {
	const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
	const painted = async () => {
		await frame();
		await new Promise((resolve) => {
			const { port1, port2 } = new MessageChannel();
			port1.onmessage = () => resolve();
			port2.postMessage(null);
		});
	};
	const shows = (selector) => document.querySelector(selector) !== null;
	// Time the main thread was too busy to answer, for the engines that don't
	// tell the CPU time. Asking all the time takes some of it.
	const busy = { ms: 0, long: 0, worst: 0, on: false };
	const { port1, port2 } = new MessageChannel();
	let last = 0;
	port1.onmessage = () => {
		const now = performance.now();
		const gap = now - last;
		if (gap > 1) busy.ms += gap;
		if (gap > 50) busy.long += 1;
		busy.worst = Math.max(busy.worst, gap);
		last = now;
		if (busy.on) port2.postMessage(null);
	};
	const bench = {
		frame,
		shows,
		/** Does something and gives how long the page took to show `selector` after it. */
		until: async (act, selector) => {
			const start = performance.now();
			act();
			for (let n = 0; n < 1200 && !shows(selector); n++) await frame();
			if (!shows(selector)) throw new Error(`${selector} never showed`);
			await painted();
			return performance.now() - start;
		},
		/** The frames and the main thread's work over `ms`, with `step` before each frame. */
		record: async (ms, step) => {
			const times = [];
			Object.assign(busy, { ms: 0, long: 0, worst: 0, on: bench.asks });
			last = performance.now();
			if (busy.on) port2.postMessage(null);
			let before = await frame();
			const from = before;
			for (let n = 0; before - from < ms; n++) {
				step?.(n);
				const now = await frame();
				times.push(now - before);
				before = now;
			}
			busy.on = false;
			times.sort((a, b) => a - b);
			return {
				"p95 frame ms": times[Math.floor((times.length - 1) * 0.95)],
				"dropped frames": times.reduce(
					(sum, t) => sum + Math.max(0, Math.round(t / 16.67) - 1),
					0
				),
				...(bench.asks
					? {
							"busy %": (busy.ms / (before - from)) * 100,
							"tasks over 50 ms": busy.long,
							"longest task ms": busy.worst,
						}
					: {}),
			};
		},
		keys: [],
		asks: false,
	};
	window.bench = bench;
	// From a key to the frame that shows it.
	addEventListener(
		"keydown",
		(event) => {
			const at = event.timeStamp;
			void painted().then(() => bench.keys.push(performance.now() - at));
		},
		true
	);
	// React tells this hook of each commit. The page counts them, see heavy-day.ts.
	window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
		supportsFiber: true,
		renderers: new Map(),
		inject: () => 1,
		onCommitFiberRoot: () => window.benchRenders?.counted(),
		onCommitFiberUnmount: () => {},
		onPostCommitFiberRoot: () => {},
	};
};
// Without the counts the hook would only cost time.
const timingOnly = () => delete window.__REACT_DEVTOOLS_GLOBAL_HOOK__;

const median = (values) => {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor((sorted.length - 1) / 2)];
};

const row = (n) => `[data-agent-row="bench-${n}"]`;
const pane = (n) => `[data-agent-pane="bench-${n}"]`;
const talk = (n) => `${pane(n)} [data-index] [data-quote-item]`;
const scroller = (n) => `${pane(n)} [role="region"]`;

/** Opens an agent from the sidebar and gives how long its conversation took to show. */
const openAgent = (page, n) =>
	page.evaluate(
		([from, to]) => window.bench.until(() => document.querySelector(from).click(), to),
		[row(n), talk(n)]
	);

/** The agents at rest the sidebar has a row for, by number. */
const resting = (page) =>
	page.evaluate(() =>
		[...document.querySelectorAll('[data-agent-row^="bench-"]')]
			.map((el) => Number(el.dataset.agentRow.slice("bench-".length)))
			.filter((n) => n >= 10)
			.sort((a, b) => a - b)
	);

const press = (page, key, selector) =>
	page.evaluate(
		([key, selector]) =>
			window.bench.until(
				() =>
					document.activeElement.dispatchEvent(
						new KeyboardEvent("keydown", {
							key: key.at(-1),
							code: key.at(-1) === "," ? "Comma" : `Key${key.at(-1).toUpperCase()}`,
							metaKey: true,
							shiftKey: key.includes("Shift"),
							bubbles: true,
							cancelable: true,
						})
					),
				selector
			),
		[key, selector]
	);

// The parts, each in a fresh page with the app open. `probe` times one thing
// and names its numbers. The ones that only open something do it in a page
// where no agent works, so the CPU time is all theirs.
const PARTS = {
	"Sitting still": {
		run: (page, probe) =>
			probe("Sitting still", () => page.evaluate(() => window.bench.record(5000))),
	},
	Switching: {
		quiet: true,
		run: async (page, probe) => {
			const agents = (await resting(page)).slice(0, 10);
			const each = async () => {
				const times = [];
				for (const n of agents) times.push(await openAgent(page, n));
				await page.waitForTimeout(300);
				return { "median ms": median(times) };
			};
			await probe("Open ten 5,000 item conversations", each);
			await probe("Switch back to the ten", each);
		},
	},
	Scrolling: {
		quiet: true,
		run: async (page, probe) => {
			await openAgent(page, 12);
			await page.waitForTimeout(500);
			await probe("Scroll up 6 s", () =>
				page.evaluate((selector) => {
					const el = document.querySelector(selector);
					return window.bench.record(6000, () => {
						el.dispatchEvent(new WheelEvent("wheel", { deltaY: -80, bubbles: true }));
						el.scrollTop -= 80;
					});
				}, scroller(12))
			);
		},
	},
	Streaming: {
		run: async (page, probe) => {
			await openAgent(page, 2);
			await page.waitForTimeout(500);
			await probe("One reply streaming 12 s", () =>
				page.evaluate(() => window.bench.record(12_000))
			);
		},
	},
	// As after scrolling far up: four thousand items here while a reply comes in.
	"Streaming long": {
		page: 4000,
		run: async (page, probe) => {
			await openAgent(page, 2);
			await page.waitForTimeout(1500);
			await probe("One reply streaming 12 s, 4,000 items loaded", () =>
				page.evaluate(() => window.bench.record(12_000))
			);
		},
	},
	Typing: {
		run: async (page, probe) => {
			await openAgent(page, 2);
			await page
				.locator(`${pane(2)} [contenteditable="true"]`)
				.first()
				.click();
			await page.evaluate(() => void (window.bench.keys.length = 0));
			await probe("Type 120 letters while one streams", async () => {
				await page.keyboard.type(
					"The meter still asks too often, so look at who asks first. ".repeat(2),
					{ delay: 40 }
				);
				const keys = await page.evaluate(() => window.bench.keys);
				return {
					"key to screen ms": median(keys),
					"key to screen p95 ms": [...keys].sort((a, b) => a - b)[
						Math.floor(keys.length * 0.95)
					],
				};
			});
		},
	},
	Opening: {
		quiet: true,
		run: async (page, probe) => {
			await openAgent(page, 12);
			await page.waitForTimeout(500);
			const open = (key, selector) => async () => {
				const ms = await press(page, key, selector);
				await page.waitForTimeout(300);
				return { ms };
			};
			for (const time of ["", " again"]) {
				await probe(`Open the palette${time}`, open("k", '[role="dialog"] input'));
				await page.keyboard.press("Escape");
				await page.waitForTimeout(300);
				await probe(`Open Settings${time}`, open(",", '[role="dialog"] input'));
				await page.keyboard.press("Escape");
				await page.waitForTimeout(300);
			}
		},
	},
	Changes: {
		quiet: true,
		run: async (page, probe) => {
			await openAgent(page, 12);
			await page.waitForTimeout(500);
			await probe("Open Changes with 80 files", async () => {
				const ms = await press(page, "Shift+e", "diffs-container, [data-changes-file]");
				await page.waitForTimeout(2000);
				return { ms };
			});
			await probe("Scroll Changes 4 s", () =>
				page.evaluate(() => {
					const all = [...document.querySelectorAll("*")].filter(
						(el) =>
							el.scrollHeight > el.clientHeight + 400 &&
							getComputedStyle(el).overflowY !== "visible" &&
							el.clientWidth > 300 &&
							!el.closest("[data-agent-pane]")
					);
					const el = all.sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
					return window.bench.record(4000, () => void (el.scrollTop += 80));
				})
			);
		},
	},
	Resizing: {
		run: async (page, probe) => {
			await openAgent(page, 2);
			await page.evaluate(
				(selector) =>
					document
						.querySelector(selector)
						.dispatchEvent(new MouseEvent("click", { altKey: true, bubbles: true })),
				row(12)
			);
			await page.waitForSelector(talk(12));
			await page.waitForTimeout(500);
			const sash = await page.locator(".dv-sash:not(.dv-disabled)").first().boundingBox();
			const [x, y] = [sash.x + sash.width / 2, sash.y + 200];
			await page.mouse.move(x, y);
			await page.mouse.down();
			await probe("Resize two panes 4 s, one streaming", async () => {
				const recording = page.evaluate(() => window.bench.record(4000));
				const until = Date.now() + 4000;
				for (let n = 0; Date.now() < until; n++) {
					await page.mouse.move(x + Math.sin(n / 12) * 220, y);
					await page.waitForTimeout(16);
				}
				return recording;
			});
			await page.mouse.up();
		},
	},
	Memory: {
		quiet: true,
		// Conversations of two pages, so the sample data holds little itself.
		items: 400,
		run: async (page, probe, cdp) => {
			if (!cdp) return;
			const heap = (when) =>
				probe(when, async () => {
					await cdp.send("HeapProfiler.collectGarbage");
					const { metrics } = await cdp.send("Performance.getMetrics");
					const of = (name) => metrics.find((m) => m.name === name).value;
					return { "heap MB": of("JSHeapUsedSize") / 1e6, nodes: of("Nodes") };
				});
			await heap("Before");
			const agents = [5, 6, 7, 8, 9, ...(await resting(page))];
			for (const n of agents) await openAgent(page, n);
			await heap(`With ${agents.length} conversations open`);
			await page.evaluate(async () => {
				for (let n = 0; n < 60; n++) {
					const close = document.querySelector('.dv-tab [aria-label^="Close "]');
					if (!close) break;
					close.click();
					await window.bench.frame();
				}
			});
			// A closed conversation's timeline stays a minute.
			await page.waitForTimeout(65_000);
			await heap("A minute after they closed");
		},
	},
};

const results = builds.map(() => new Map());
const add = (build, numbers) => {
	for (const [name, value] of Object.entries(numbers)) {
		const held = results[build].get(name) ?? [];
		held.push(value);
		results[build].set(name, held);
	}
};

const browser = await playwright[engine].launch();

/** Opens the app in a page of its own, and gives what starting it took. */
const openPage = async (build, { quiet, items, page: size } = {}) => {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const page = await context.newPage();
	const cdp = engine === "chromium" ? await context.newCDPSession(page) : null;
	await cdp?.send("Performance.enable", { timeDomain: "threadTicks" });
	page.on("pageerror", (error) => {
		if (!/ResizeObserver loop/.test(String(error))) console.error("Page error:", String(error));
	});
	await page.addInitScript(inPage);
	if (cards === "strips")
		await page.addInitScript(() => localStorage.setItem("maxhq.floating-cards", "off"));
	if (!counting) await page.addInitScript(timingOnly);
	if (!cdp) await page.addInitScript(() => void (window.bench.asks = true));
	// When the sidebar first had its rows, to the frame.
	await page.addInitScript(() => {
		const look = () => {
			if (!window.bench.shows('[data-agent-row="bench-2"]'))
				return requestAnimationFrame(look);
			window.bench.shown = performance.now();
		};
		requestAnimationFrame(look);
	});
	const query = new URLSearchParams({
		...(quiet ? { quiet: "" } : {}),
		...(cards === undefined ? {} : { cards: "" }),
		...(items ? { items } : {}),
		...(size ? { page: size } : {}),
	});
	const url = `http://${HOSTS[build]}:${PORT}/?${query}`;
	await page.goto(url, { waitUntil: "commit" });
	await page.waitForSelector(row(2));
	const spent = await cpu(cdp);
	const started = await page.evaluate(async () => {
		while (!window.bench.shown) await window.bench.frame();
		const paint = performance.getEntriesByName("first-contentful-paint")[0];
		return {
			"first paint ms": paint?.startTime ?? Number.NaN,
			"sidebar ms": window.bench.shown,
		};
	});
	return { context, page, cdp, started: { ...started, ...spent } };
};

// The main thread's CPU time so far.
const cpu = async (cdp) => {
	if (!cdp) return {};
	const { metrics } = await cdp.send("Performance.getMetrics");
	const ms = (metric) => metrics.find((m) => m.name === metric).value * 1000;
	return {
		"CPU ms": ms("TaskDuration"),
		"script ms": ms("ScriptDuration"),
		"style and layout ms": ms("LayoutDuration") + ms("RecalcStyleDuration"),
	};
};

const named = (what, numbers) =>
	Object.fromEntries(Object.entries(numbers).map(([name, value]) => [`${what}: ${name}`, value]));

const wanted = Object.entries(PARTS).filter(([name]) =>
	name.toLowerCase().includes(only.toLowerCase())
);

if (counting) {
	for (const [name, part] of wanted) {
		if (name === "Memory") continue;
		const { context, page } = await openPage(0, part);
		await page.waitForTimeout(1000);
		await part.run(page, async (what, act) => {
			await page.evaluate(() => window.benchRenders.reset());
			await act();
			const { commits, rows } = await page.evaluate(() => window.benchRenders.report());
			console.log(`\n${what}: ${commits} commits`);
			console.table(rows.slice(0, Number(flags.get("rows") ?? 40)));
		});
		await context.close();
	}
} else {
	const profile = async (cdp, what, build, run, act) => {
		if (!cdp || !profiles) return act();
		await cdp.send("Profiler.enable");
		await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
		await cdp.send("Profiler.start");
		const numbers = await act();
		const { profile } = await cdp.send("Profiler.stop");
		mkdirSync(profiles, { recursive: true });
		const file = `${what.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${build}-${run}.cpuprofile`;
		writeFileSync(path.join(profiles, file), JSON.stringify(profile));
		return numbers;
	};
	const all = only ? wanted : [["Starting", null], ...wanted];
	for (let run = 0; run < runs; run++) {
		for (const [name, part] of all) {
			for (const build of builds.keys()) {
				const { context, page, cdp, started } = await openPage(build, part ?? {});
				if (part === null) add(build, named(name, started));
				else {
					await page.waitForTimeout(700);
					await part.run(
						page,
						async (what, act) => {
							const before = await cpu(cdp);
							const numbers = await profile(cdp, what, build, run, act);
							const after = await cpu(cdp);
							for (const key of Object.keys(after)) after[key] -= before[key];
							add(
								build,
								named(what, name === "Memory" ? numbers : { ...numbers, ...after })
							);
						},
						cdp
					);
				}
				await context.close();
			}
		}
	}
	const shown = (value) => (Number.isFinite(value) ? Number(value.toFixed(1)) : "");
	const table = {};
	for (const [name, values] of results[0]) {
		const after = median(values);
		const before = results[1] && median(results[1].get(name) ?? [Number.NaN]);
		table[name] = {
			...(results[1] ? { before: shown(before) } : {}),
			[results[1] ? "after" : "median"]: shown(after),
			...(results[1] && before ? { "change %": shown((after / before - 1) * 100) } : {}),
			runs: values.map(shown).join(" "),
			...(results[1] ? { "runs before": results[1].get(name)?.map(shown).join(" ") } : {}),
		};
	}
	console.table(table);
}
await browser.close();
server.close();
