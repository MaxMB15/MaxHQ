// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Presses the main button of an agent's approval in the smallest window, with
// the caret in the message box, and checks that the button stays under the
// pointer and gets the click. The press takes the focus from the box, and what
// the pane then folds must not move the card before you let go. Build the app
// on its sample data first, from apps/desktop:
//
//   VITE_MAXHQ_DATA=mock pnpm exec vite build --outDir ../../target/press/app
//
// and then, from the root, with Playwright's folder in PLAYWRIGHT:
//
//   node scripts/bench/press.mjs target/press/app
//
//   --browser=chromium   another engine than WebKit

import { argsOf, needBuilds, playwright, serve } from "./browser.mjs";

const { flags, builds } = argsOf();
needBuilds(builds, "node scripts/bench/press.mjs BUILD [--browser=chromium]");
const { urls, stop } = await serve(builds, Number(flags.get("port") ?? 1484));
const browser = await playwright()[flags.get("browser") ?? "webkit"].launch();

/** An agent that waits for you to allow a command, in the sample data. */
const AGENT = "Release checklist";

const middle = ({ x, y, width, height }) => [x + width / 2, y + height / 2];

// Each way to press, from the caret in the box to letting go. `during` runs
// while the pointer is down.
const WAYS = {
	"a slow press": async (page, at, during) => {
		await page.mouse.move(...at);
		await page.mouse.down();
		await page.waitForTimeout(150);
		await during();
		await page.mouse.up();
	},
	"a tap on a trackpad": async (page, at, during) => {
		await page.mouse.move(...at);
		await page.mouse.down();
		await during();
		await page.mouse.up();
	},
	"a tap on a touch screen": (page, at) => page.touchscreen.tap(...at),
	"a press that began on the card's words": async (page, at, during, words) => {
		await page.mouse.move(...words);
		await page.mouse.down();
		await page.waitForTimeout(150);
		await during();
		await page.mouse.up();
		await page.waitForTimeout(300);
	},
};

let wrong = 0;
for (const [way, press] of Object.entries(WAYS)) {
	const context = await browser.newContext({
		viewport: { width: 960, height: 600 },
		hasTouch: true,
		reducedMotion: "reduce",
	});
	const page = await context.newPage();
	await page.goto(urls[0]);
	await page.getByRole("button", { name: AGENT }).first().click();
	const card = page.locator("[data-waiting-card]");
	const button = card.getByRole("button", { name: /^(\d )?Allow once/ });
	await button.waitFor();
	await page.locator("main .composer .composer-editor").focus();
	await page.waitForTimeout(500);

	const before = await button.boundingBox();
	const words = middle(await card.locator("h3").boundingBox());
	const moves = [];
	const during = async () => {
		const now = await button.boundingBox();
		moves.push(now ? Math.round(now.y - before.y) : null);
	};
	await button.evaluate((element) => {
		window.addEventListener("click", ({ target }) => {
			window.pressed ||= element.contains(target);
		});
	});
	await press(page, middle(before), during, words);
	await page.waitForTimeout(500);
	const pressed = await page.evaluate(() => window.pressed === true);
	const right = moves.every((by) => by === 0) && pressed === !way.includes("words");
	if (!right) wrong += 1;
	console.log(
		`${right ? "ok   " : "WRONG"} ${way}: ` +
			(moves.length > 0 ? `the button moved ${moves[0]} px while it was down, ` : "") +
			(pressed ? "it got the click" : "it got no click")
	);
	await context.close();
}
await browser.close();
stop();
process.exit(wrong > 0 ? 1 : 0);
