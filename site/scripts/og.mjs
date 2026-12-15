// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Redraws public/og.png, the 1200×630 card a link to the site shows when it's
// shared. The card is the hero in miniature: the logo, the title with a line
// for each sentence, and the first sentence of the tagline, taken from the
// English strings so the card follows the site's own copy, in the site's
// fonts and colors.
//
//   pnpm --filter @maxhq/site og
//
// It needs a Chromium-family browser to draw the page. Set CHROME to its
// binary, or it looks for Chrome, Chromium or Edge in the usual places and
// then for the Chromium that Playwright downloads.

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, platform, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const site = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(site, "public", "og.png");
const WIDTH = 1200;
const HEIGHT = 630;

const en = JSON.parse(readFileSync(join(site, "src", "i18n", "en.json"), "utf8"));
const text = (key) => {
	if (!(key in en)) throw new Error(`en.json has no "${key}"`);
	return en[key];
};
const TAGLINE =
	"Claude Code, Codex, Cursor and any ACP agent, on your computer, your Linux servers, their containers and WSL. Watch them on macOS, Windows or Linux, and answer from your phone when you're away.";
// The card has room for the first sentence only.
const tagline = text(TAGLINE).split(/(?<=\.)\s/)[0];

const escape = (s) =>
	s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const css = (pkg, file) => pathToFileURL(join(site, "node_modules", pkg, file)).href;

const logo = readFileSync(join(site, "public", "favicon.svg"), "utf8").replace(
	"<svg ",
	'<svg class="logo" '
);

// Each sentence of the title gets a line of its own, so none breaks midway.
const sentences = (s) => s.split(/(?<=\.)\s/);

const chip = (dot, label) =>
	`<span class="chip"><span class="dot" style="background:${dot}"></span>${escape(label)}</span>`;

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<link rel="stylesheet" href="${css("@fontsource-variable/archivo", "wdth.css")}">
<link rel="stylesheet" href="${css("@fontsource-variable/geist-mono", "wght.css")}">
<style>
	html, body { margin: 0; width: ${WIDTH}px; height: ${HEIGHT}px; overflow: hidden; }
	body {
		background-color: #0b0e12;
		background-image:
			linear-gradient(#161a21 1px, transparent 1px),
			linear-gradient(90deg, #161a21 1px, transparent 1px);
		background-size: 48px 48px;
		color: #f3f6fa;
		font-family: "Archivo Variable", sans-serif;
		-webkit-font-smoothing: antialiased;
		box-sizing: border-box;
		padding: 60px 72px 64px;
		display: flex;
		flex-direction: column;
	}
	.brand { display: flex; align-items: center; gap: 16px; }
	.logo { width: 56px; height: 56px; }
	.name { font-size: 30px; font-weight: 760; font-stretch: 118%; }
	h1 {
		margin: 44px 0 0;
		font-size: 80px;
		font-weight: 780;
		font-stretch: 122%;
		letter-spacing: -0.03em;
		line-height: 0.92;
	}
	h1 span { display: block; }
	h1 .accent { color: #4692f6; }
	p {
		margin: 30px 0 0;
		max-width: 760px;
		font-size: 22px;
		line-height: 1.6;
		color: #c9d0da;
	}
	.chips { margin-top: auto; display: flex; gap: 12px; }
	.chip {
		display: inline-flex;
		align-items: center;
		gap: 10px;
		padding: 11px 16px;
		border: 1px solid #222832;
		border-radius: 10px;
		background: #12161c;
		font: 500 18px "Geist Mono Variable", monospace;
		color: #e8ecf2;
	}
	.dot { width: 10px; height: 10px; border-radius: 50%; }
</style>
</head>
<body>
	<div class="brand">${logo}<span class="name">MaxHQ</span></div>
	<h1>${sentences(text("Any agent. Any machine."))
		.map((line) => `<span>${escape(line)}</span>`)
		.join("")}<span class="accent">${escape(text("One window."))}</span></h1>
	<p>${escape(tagline)}</p>
	<div class="chips">${chip("#3fb37f", text("Working"))}${chip("#e8c547", text("Needs you"))}${chip("#5b6472", text("Done"))}</div>
</body>
</html>
`;

// The newest Chromium Playwright has downloaded, if any.
const playwrightChromium = () => {
	const caches = {
		darwin: join(homedir(), "Library", "Caches", "ms-playwright"),
		linux: join(homedir(), ".cache", "ms-playwright"),
		win32: join(process.env.LOCALAPPDATA ?? "", "ms-playwright"),
	};
	const cache = caches[platform()];
	if (!cache || !existsSync(cache)) return [];
	const builds = readdirSync(cache)
		.filter((d) => /^chromium-\d+$/.test(d))
		.sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
	const inside = {
		darwin: [
			"chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
			"chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
			"chrome-mac/Chromium.app/Contents/MacOS/Chromium",
		],
		linux: ["chrome-linux64/chrome", "chrome-linux/chrome"],
		win32: ["chrome-win64/chrome.exe", "chrome-win/chrome.exe"],
	}[platform()];
	return builds.flatMap((b) => inside.map((p) => join(cache, b, p)));
};

const browser = () => {
	const installed = {
		darwin: [
			"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
			"/Applications/Chromium.app/Contents/MacOS/Chromium",
			"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
		],
		linux: [
			"/usr/bin/google-chrome",
			"/usr/bin/chromium",
			"/usr/bin/chromium-browser",
			"/usr/bin/microsoft-edge",
		],
		win32: [
			join(process.env.PROGRAMFILES ?? "", "Google/Chrome/Application/chrome.exe"),
			join(process.env["PROGRAMFILES(X86)"] ?? "", "Microsoft/Edge/Application/msedge.exe"),
		],
	}[platform()];
	const found = [process.env.CHROME, ...(installed ?? []), ...playwrightChromium()].find(
		(p) => p && existsSync(p)
	);
	if (!found) {
		throw new Error(
			"No Chromium-family browser found. Set CHROME to one, or run `npx playwright install chromium`."
		);
	}
	return found;
};

const dir = mkdtempSync(join(tmpdir(), "maxhq-og-"));
try {
	const page = join(dir, "og.html");
	writeFileSync(page, html);
	execFileSync(
		browser(),
		[
			"--headless=new",
			"--disable-gpu",
			"--hide-scrollbars",
			"--allow-file-access-from-files",
			"--force-device-scale-factor=1",
			`--window-size=${WIDTH},${HEIGHT}`,
			// Gives the web fonts time to load before the shot.
			"--virtual-time-budget=5000",
			`--user-data-dir=${join(dir, "profile")}`,
			`--screenshot=${out}`,
			pathToFileURL(page).href,
		],
		{ stdio: ["ignore", "ignore", "pipe"] }
	);
	console.log(`Wrote ${out}`);
} finally {
	rmSync(dir, { recursive: true, force: true });
}
