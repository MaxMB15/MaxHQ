// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Looks for layout trouble all over the desktop app: text cut with no way to
// read it, things over each other or out of their box, controls too small or
// out of reach, uneven rows, scroll bars nobody wants, and a waiting card
// whose answer is out of sight or moves as you press it. It opens every view of
// apps/desktop/src/dev/stress-views.ts with names of one letter or eighty, at
// the sizes people use, and layout-check.mjs finds the trouble. From the root,
// with Playwright's folder in PLAYWRIGHT:
//
//   node scripts/bench/layout.mjs --build
//
// It writes report.md, findings.json and a picture of each finding to
// target/layout/run. The report names the component that drew each one.
//
//   --build                    builds the app first, into target/layout/app
//   --quick                    the setups and views that show most, in a minute
//   --setups=small-long,wide   only these of the setups below
//   --views=Settings,Changes   only the views with one of these in their names
//   --out=<folder>             where the report goes
//   --shots=all                a picture of every view as well
//   --browser=chromium         another engine than WebKit
//
// A folder on the command line is a build to look at in place of that one,
// such as one from before a change.

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { argsOf, needBuilds, playwright, serve } from "./browser.mjs";
import { inPage } from "./layout-check.mjs";

const { flags, builds } = argsOf();
const app = builds[0] ?? path.resolve("target/layout/app");

// The app as it ships, but on the data that's hard to lay out, and with
// React's profiler, which keeps the components' names for the report.
if (flags.has("build")) {
	const desktop = path.resolve("apps/desktop");
	const own = createRequire(path.join(desktop, "package.json"));
	const { build } = await import(pathToFileURL(own.resolve("vite")));
	await build({
		root: desktop,
		configFile: path.join(desktop, "vite.config.ts"),
		logLevel: "warn",
		resolve: {
			alias: [
				{ find: /^@\/data$/, replacement: path.join(desktop, "src/dev/stress-day.ts") },
				{ find: /^react-dom\/client$/, replacement: "react-dom/profiling" },
			],
		},
		build: { outDir: app, emptyOutDir: true, minify: false, reportCompressedSize: false },
	});
}
needBuilds([app], "node scripts/bench/layout.mjs [BUILD] [--build] [--quick] [--views=...]");
const out = path.resolve(flags.get("out") ?? "target/layout/run");

// How the window can be. The interface size works as a browser's zoom, so
// the layout sees a window of the real size divided by it, and it never sees
// less than 960 by 600: at 150% a window of 1440 by 900 is laid out as the
// smallest one. `size` is what the layout sees.
const SETUPS = {
	/** The smallest window, and a 1440 by 900 one at 150%. */
	small: { size: [960, 600], names: "usual" },
	"small-long": { size: [960, 600], names: "long" },
	"small-german": { size: [960, 600], names: "long", lang: "de" },
	"small-french": { size: [960, 600], names: "usual", lang: "fr", theme: "light" },
	"small-spanish": { size: [960, 600], names: "usual", lang: "es" },
	"small-dutch": { size: [960, 600], names: "usual", lang: "nl", theme: "light" },
	"small-first": { size: [960, 600], many: 0 },
	"small-hundred": { size: [960, 600], names: "long", many: 100 },
	/** The sidebar at its widest leaves the least for the rest. */
	"side-widest": { size: [1024, 700], names: "unbroken", sidebar: 480 },
	"side-narrowest": { size: [1024, 700], names: "long", sidebar: 220 },
	/** 1440 by 900 at 125%. */
	larger: { size: [1152, 720], names: "usual", zoom: 1.25 },
	middle: { size: [1280, 800], names: "long", lang: "de" },
	usual: { size: [1440, 900], names: "usual" },
	"usual-short": { size: [1440, 900], names: "short", many: 1 },
	"usual-long": { size: [1440, 900], names: "long", theme: "light" },
	"usual-hundred": { size: [1440, 900], names: "unbroken", many: 100 },
	wide: { size: [1920, 1200], names: "long" },
	/** 1920 by 1200 at 80%. */
	smaller: { size: [2400, 1500], names: "usual", zoom: 0.8 },
};

/** The kinds of trouble, the worst first. */
const KINDS = [
	"answer moves",
	"question covered",
	"answer out of sight",
	"waiting card hidden",
	"no room to read",
	"open tab cut",
	"control outside the window",
	"control cut away",
	"control covered",
	"over each other",
	"cut away",
	"cut to nothing",
	"cut hard",
	"outside its box",
	"outside the window",
	"control cut",
	"squeezed",
	"cut, not readable",
	"the page scrolls",
	"scrolls sideways",
	"uneven rows",
	"uneven gaps",
	"scrolls by a hair",
	"control too small",
];

// Where most of what can go wrong does, for a look after each change.
const QUICK = {
	setups: ["small-long", "usual"],
	views: [
		"agent-release",
		"agent-m1-lead",
		"agent-gtfs",
		"panes",
		"tabs",
		"open pr",
		"beside",
		"pull requests",
		"notifications",
	],
};

const quick = flags.has("quick");
const list = (flag) => flags.get(flag)?.split(",") ?? (quick ? QUICK[flag] : null);
const wanted = list("setups") ?? Object.keys(SETUPS);
const only = (list("views") ?? [""]).map((name) => name.toLowerCase());
const { urls, stop } = await serve([app], Number(flags.get("port") ?? 1483));

rmSync(out, { recursive: true, force: true });
mkdirSync(path.join(out, "shots"), { recursive: true });

const browser = await playwright()[flags.get("browser") ?? "webkit"].launch();
const kept = new Map();
const failed = [];
const slug = (text) =>
	text
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "");

/** Counts what the page has wrong now, with a picture of each thing the first time it shows. */
const look = async (page, setup, view, scrolled = false) => {
	const found = await page.evaluate((away) => window.layoutCheck(away), scrolled);
	await note(page, setup, view, found);
};

const note = async (page, setup, view, found) => {
	const [width, height] = SETUPS[setup].size;
	for (const one of found) {
		const key = [one.kind, one.owners.slice(0, 2).join("<"), one.look].join("|");
		const held = kept.get(key) ?? {
			...one,
			setups: new Set(),
			views: new Set(),
			times: 0,
			seen: null,
		};
		held.times += 1;
		held.setups.add(setup);
		held.views.add(view);
		if (!held.shot) {
			const { x, y } = one.at;
			const onScreen =
				x < width && y < height && x + one.at.width > 0 && y + one.at.height > 0;
			if (onScreen) {
				held.shot = `${String(kept.size).padStart(4, "0")}-${slug(one.kind)}.png`;
				held.seen = { setup, view, text: one.text, detail: one.detail };
				const left = Math.max(0, Math.min(x - 60, width - 200));
				const top = Math.max(0, Math.min(y - 60, height - 120));
				const clip = {
					x: left,
					y: top,
					width: Math.min(width - left, Math.max(260, one.at.width + 120), 900),
					height: Math.min(height - top, Math.max(140, one.at.height + 120), 700),
				};
				await page.evaluate((at) => {
					const mark = Object.assign(document.createElement("div"), {
						id: "layout-mark",
					});
					mark.style.cssText = `position:fixed;left:${at.x - 2}px;top:${at.y - 2}px;width:${at.width + 4}px;height:${at.height + 4}px;outline:2px solid #ff2d95;z-index:99999;pointer-events:none`;
					document.body.append(mark);
				}, one.at);
				await page
					.screenshot({ path: path.join(out, "shots", held.shot), clip })
					.catch(() => {});
				await page.evaluate(() => document.getElementById("layout-mark")?.remove());
			}
		}
		kept.set(key, held);
	}
};

// Presses each button of a waiting card from the composer, and looks whether
// it's still under the pointer a moment later. It lets go somewhere else, so
// nothing gets answered.
const press = async (page, setup, view) => {
	const answers = (compose) => page.evaluate((go) => window.layoutAnswers(go), compose);
	const moved = [];
	for (let n = 0; n < (await answers(true)).length; n++) {
		await page.waitForTimeout(120);
		const before = (await answers(false))[n];
		if (!before?.shows) continue;
		const { x, y, width, height } = before.at;
		await page.mouse.move(x + width / 2, y + height / 2);
		await page.mouse.down();
		await page.waitForTimeout(300);
		const after = (await answers(false))[n]?.at;
		await page.mouse.move(1, 1);
		await page.mouse.up();
		// One that only grew, as the microphone does while it listens, is still
		// where you pressed it.
		const least = (a, b) => Math.round(Math.abs(a) < Math.abs(b) ? a : b);
		const by = after
			? [
					least(after.x - x, after.x + after.width - x - width),
					least(after.y - y, after.y + after.height - y - height),
				]
			: null;
		if (by === null || by.some((px) => px !== 0))
			moved.push({
				...before,
				kind: "answer moves",
				look: "button",
				label: "",
				detail: by
					? `${by[0]} by ${by[1]} px while it's pressed from the composer`
					: "it goes while it's pressed",
			});
	}
	await note(page, setup, view, moved);
};

const steps = (page) =>
	page.evaluate(() => {
		const region = [...document.querySelectorAll('[data-agent-pane] [role="region"]')].find(
			(el) => el.getClientRects().length > 0
		);
		window.layoutScroller = region ?? null;
		return region
			? Math.min(8, Math.ceil(region.scrollHeight / Math.max(200, region.clientHeight)))
			: 0;
	});

for (const setup of wanted) {
	const {
		size,
		names = "usual",
		many,
		lang = "en",
		theme = "dark",
		sidebar,
		zoom = 1,
	} = SETUPS[setup];
	const context = await browser.newContext({
		viewport: { width: size[0], height: size[1] },
		deviceScaleFactor: zoom,
		colorScheme: theme,
		reducedMotion: "reduce",
	});
	await context.addInitScript(
		([theme, lang, width]) => {
			localStorage.clear();
			localStorage.setItem("maxhq.theme", theme);
			localStorage.setItem("maxhq.interface-language", lang);
			if (width) localStorage.setItem("maxhq.sidebar", JSON.stringify({ version: 1, width }));
		},
		[theme, lang, sidebar]
	);
	await context.addInitScript(inPage);
	const page = await context.newPage();
	page.setDefaultTimeout(30_000);
	const start = async (scenario) => {
		const query = new URLSearchParams({
			names,
			...(many === undefined ? {} : { many }),
			...(scenario ? { scenario } : {}),
		});
		await page.goto(`${urls[0]}?${query}`, { waitUntil: "commit" });
		await page.waitForFunction(() => window.stress && document.querySelector("nav") !== null);
		await page.waitForTimeout(350);
	};
	await start();
	if (await page.evaluate(() => window.layoutHovers()))
		await context.addInitScript(() => void (window.layoutTells = true));
	const views = (await page.evaluate(() => window.stress.views)).filter(({ name }) =>
		only.some((part) => name.toLowerCase().includes(part))
	);
	const from = Date.now();
	for (const { name, scrolls, scenario } of views) {
		try {
			await start(scenario);
			await page.evaluate((view) => window.stress.open(view), name);
			await page.waitForTimeout(500);
			await look(page, setup, name);
			await press(page, setup, name);
			if (flags.get("shots") === "all") {
				// The conversation follows what the last press changed.
				await page.waitForTimeout(200);
				const file = `view-${slug(setup)}-${slug(name)}.png`;
				await page.screenshot({ path: path.join(out, "shots", file) });
			}
			// A long conversation only draws what's near the screen.
			for (let step = scrolls ? (await steps(page)) - 2 : -1; step >= 0; step--) {
				await page.evaluate((n) => {
					const el = window.layoutScroller;
					el.dispatchEvent(new WheelEvent("wheel", { deltaY: -80, bubbles: true }));
					el.scrollTop = n * el.clientHeight;
				}, step);
				await page.waitForTimeout(250);
				await look(page, setup, name, true);
			}
		} catch (error) {
			failed.push({ setup, view: name, why: String(error).split("\n")[0].slice(0, 160) });
		}
	}
	console.log(
		`${setup}: ${views.length} views in ${Math.round((Date.now() - from) / 1000)} s, ${kept.size} findings so far`
	);
	await context.close();
}
await browser.close();
stop();

const findings = [...kept.values()]
	.map((one) => ({ ...one, setups: [...one.setups], views: [...one.views] }))
	.sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || b.times - a.times);
writeFileSync(path.join(out, "findings.json"), JSON.stringify({ findings, failed }, null, "\t"));

const cell = (text) => String(text).replaceAll("|", "\\|").replaceAll("\n", " ");
const table = findings.map(
	(one) =>
		`| ${one.kind} | ${cell(one.owners.slice(0, 3).join(" in "))} | ${cell(one.text.slice(0, 50))} | ${cell(one.detail)} | ${one.setups.join(", ")} | ${cell(one.views.slice(0, 3).join(", "))}${one.views.length > 3 ? ` and ${one.views.length - 3} more` : ""} | ${one.times} | ${one.shot ? `[picture](shots/${one.shot})` : ""} |`
);
writeFileSync(
	path.join(out, "report.md"),
	[
		`# Layout: ${findings.length} findings`,
		"",
		"| Trouble | Drawn by | Text | Detail | Setups | Views | Times | |",
		"| --- | --- | --- | --- | --- | --- | ---: | --- |",
		...table,
		"",
		...(failed.length > 0
			? [
					"## Views that didn't open",
					"",
					...failed.map((f) => `- ${f.setup}, ${f.view}: ${f.why}`),
					"",
				]
			: []),
	].join("\n")
);
const counts = Object.fromEntries(
	KINDS.map((kind) => [kind, findings.filter((one) => one.kind === kind).length]).filter(
		([, n]) => n > 0
	)
);
console.table(counts);
if (failed.length > 0) console.log(`${failed.length} views didn't open, see the report`);
console.log(path.join(out, "report.md"));
