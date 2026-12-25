// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it } from "vitest";

import {
	RESET_CREDITS_SINCE,
	type Account,
	type ActionOutcome,
	type Request,
	type Timestamp,
	type Usage,
} from "../bindings";
import { mockResetCredits } from "../data/mock-reset-credits";
import type { Ask, Result } from "../data/request-source";
import { formatDate, setLanguageChoice } from "../i18n";
import { account, entities, link, MIN, NOW } from "../test/build";
import { applySnapshot, type ViewState } from "../view/replica";
import {
	canUseReset,
	resetCreditCalls,
	resetCredits,
	resetCreditsLine,
	resetExpiry,
	resetExpiryLine,
	resetLine,
	resetQuestion,
	resetRunning,
	resetSpends,
} from "./reset-credits";

const usage = (reset_credits: number | null): Usage => ({
	checked_at: NOW,
	source: "codex_app_server",
	windows: [{ scope: null, window_minutes: 300, used_percent: 80, resets_at: NOW + 3_600_000 }],
	reset_credits,
});

const codex = (count: number | null, over: Partial<Account> = {}): Account =>
	account({
		id: "acct-codex",
		vendor: "codex",
		label: "Codex",
		config_dir: "/Users/someone/.codex",
		usage: usage(count),
		...over,
	});

const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Local noon on a day, as the clock reads it. NOW is 25 October 2026. */
const noon = (year: number, month: number, day: number): Timestamp =>
	new Date(year, month - 1, day, 12).getTime();

/** A Codex account with `count` banked that maxd listed as expiring at `expiry`. */
const listed = (count: number, expiry: (Timestamp | null)[] | null | undefined): Account =>
	codex(count, { usage: { ...usage(count), reset_credit_expiry: expiry } });

/** What the expiry line says at NOW. */
const says = (count: number, expiry: (Timestamp | null)[]) =>
	resetExpiryLine(listed(count, expiry), NOW)?.text;

/** A view whose Mac link speaks `protocol`. */
const viewWith = (protocol: number | null, accounts: Account[]): ViewState =>
	applySnapshot({
		seq: 1,
		entities: entities({
			links: [link({ id: "mac", device: "dev-mac", route: { type: "local" }, protocol })],
			accounts,
		}),
	});

describe("banked resets", () => {
	it("says how many a Codex account has banked", () => {
		expect(resetCreditsLine(codex(1))).toBe("1 reset banked");
		expect(resetCreditsLine(codex(2))).toBe("2 resets banked");
		expect(resetCreditsLine(codex(1200))).toBe("1,200 resets banked");
	});

	it("says nothing when none are banked or nothing said", () => {
		expect(resetCreditsLine(codex(0))).toBeUndefined();
		expect(resetCreditsLine(codex(null))).toBeUndefined();
		expect(resetCreditsLine(codex(null, { usage: null }))).toBeUndefined();
		expect(resetCredits(codex(null, { usage: null }))).toBeNull();
		// Only Codex and Claude have resets.
		const cursor = codex(3, { vendor: "cursor", label: "Cursor" });
		expect(resetCredits(cursor)).toBeNull();
		expect(resetCreditsLine(cursor)).toBeUndefined();
	});

	it("shows Use reset only with a reset banked and a maxd that can spend it", () => {
		const two = codex(2);
		expect(canUseReset(viewWith(RESET_CREDITS_SINCE, [two]), two)).toBe(true);
		expect(canUseReset(viewWith(RESET_CREDITS_SINCE + 3, [two]), two)).toBe(true);
		// A maxd from before the request, or one that hasn't said.
		expect(canUseReset(viewWith(RESET_CREDITS_SINCE - 1, [two]), two)).toBe(false);
		expect(canUseReset(viewWith(null, [two]), two)).toBe(false);
		// None to spend.
		const none = codex(0);
		expect(canUseReset(viewWith(RESET_CREDITS_SINCE, [none]), none)).toBe(false);
		const unknown = codex(null);
		expect(canUseReset(viewWith(RESET_CREDITS_SINCE, [unknown]), unknown)).toBe(false);
	});

	it("leaves Use reset off for a login maxd brokers or another vendor", () => {
		const brokered = codex(2, { login: "chat_gpt_sign_in" });
		expect(canUseReset(viewWith(RESET_CREDITS_SINCE, [brokered]), brokered)).toBe(false);
		const claude = codex(2, { vendor: "claude" });
		expect(canUseReset(viewWith(RESET_CREDITS_SINCE, [claude]), claude)).toBe(false);
		// A device with no link at all.
		const elsewhere = codex(2, { device: "dev-gone" });
		expect(canUseReset(viewWith(RESET_CREDITS_SINCE, [elsewhere]), elsewhere)).toBe(false);
	});

	it("asks before spending one, and says when it's the last", () => {
		expect(resetQuestion(2)).toEqual({
			title: "Use a Codex reset?",
			detail: "This spends 1 of your 2 banked resets and resets this account's Codex limits now. It can't be undone.",
			action: "Use reset",
		});
		expect(resetQuestion(1).detail).toBe(
			"This spends your only banked reset and resets this account's Codex limits now. It can't be undone."
		);
		expect(resetRunning()).toBe("Using a reset…");
	});
});

describe("when banked resets expire", () => {
	afterEach(() => setLanguageChoice("en"));

	it("says how long the next one has, from within the hour to a date", () => {
		expect(says(1, [NOW + 30 * MIN])).toBe("Expires within the hour");
		expect(says(2, [NOW + 30 * MIN, NOW + 9 * DAY])).toBe("Next expires within the hour");
		expect(says(1, [NOW + HOUR])).toBe("Expires in 1 hour");
		expect(says(2, [NOW + 9 * DAY, NOW + 5 * HOUR + 59 * MIN])).toBe("Next expires in 5 hours");
		expect(says(1, [NOW + DAY])).toBe("Expires in 1 day");
		expect(says(2, [NOW + 2 * DAY + 23 * HOUR, NOW + 9 * DAY])).toBe("Next expires in 2 days");
		expect(says(2, [noon(2026, 12, 20), noon(2026, 12, 14)])).toBe("Next expires Dec 14");
		// A date in another year says the year.
		expect(says(1, [noon(2027, 1, 3)])).toBe("Expires Jan 3, 2027");
	});

	it("turns to the warning tone under three days", () => {
		const tone = (at: Timestamp) => resetExpiryLine(listed(1, [at]), NOW)?.tone;
		expect(tone(NOW + 30 * MIN)).toBe("warn");
		expect(tone(NOW + 3 * DAY - MIN)).toBe("warn");
		expect(tone(NOW + 3 * DAY)).toBe("quiet");
		expect(tone(noon(2026, 12, 14))).toBe("quiet");
		expect(resetExpiryLine(listed(1, [null]), NOW)?.tone).toBe("quiet");
	});

	it("says plainly when some or all never expire", () => {
		expect(says(1, [null])).toBe("Never expires");
		expect(says(3, [null, null, null])).toBe("None of them expire");
		expect(says(3, [null, noon(2026, 12, 14), null])).toBe(
			"Next expires Dec 14 · 2 never expire"
		);
		expect(says(2, [NOW + 2 * DAY, null])).toBe("Next expires in 2 days · 1 never expires");
	});

	it("says how many Codex listed when it cut the list short, with no dates made up", () => {
		expect(says(5, [noon(2026, 12, 20), noon(2026, 12, 14)])).toBe(
			"Next expires Dec 14 · Codex gave dates for 2 of 5"
		);
		// The two it listed never expire, but the other three might.
		expect(says(5, [null, null])).toBe("2 never expire · Codex gave dates for 2 of 5");
		expect(resetExpiry(listed(5, [null, noon(2026, 12, 14)]), NOW)).toEqual({
			count: 5,
			next: noon(2026, 12, 14),
			never: 1,
			listed: 2,
		});
	});

	it("leaves out a date already past", () => {
		expect(says(2, [NOW - HOUR, NOW + 2 * DAY])).toBe("Next expires in 2 days");
		expect(says(1, [NOW - HOUR])).toBeUndefined();
		expect(says(1, [NOW])).toBeUndefined();
	});

	it("says nothing until maxd lists them, or with none banked", () => {
		// A maxd from before protocol 72 never lists them.
		expect(resetExpiryLine(codex(2), NOW)).toBeUndefined();
		expect(resetExpiryLine(listed(2, null), NOW)).toBeUndefined();
		expect(resetExpiryLine(listed(2, []), NOW)).toBeUndefined();
		expect(resetExpiryLine(listed(0, [NOW + DAY]), NOW)).toBeUndefined();
		expect(resetExpiry(listed(0, [NOW + DAY]), NOW)).toBeNull();
		const cursor = codex(2, {
			vendor: "cursor",
			label: "Cursor",
			usage: { ...usage(2), reset_credit_expiry: [NOW + DAY] },
		});
		expect(resetExpiryLine(cursor, NOW)).toBeUndefined();
	});

	it("writes the date in the interface language", () => {
		setLanguageChoice("nl");
		const date = formatDate(noon(2026, 12, 14), { month: "short", day: "numeric" });
		expect(date).not.toBe("Dec 14");
		expect(says(2, [noon(2026, 12, 14), noon(2026, 12, 20)])).toBe(
			`Volgende verloopt op ${date}`
		);
		expect(says(2, [NOW + 2 * DAY, NOW + 9 * DAY])).toBe("Volgende verloopt over 2 dagen");
	});
});

describe("a spend's line", () => {
	const answer = (outcome: "reset" | "nothing_to_reset" | "no_credit" | "already_redeemed") =>
		resetLine({ status: "ok", data: { status: "reset_credit", outcome } });

	it("says what each outcome came to", () => {
		expect(answer("reset")).toEqual({
			text: "Reset used. This account's Codex limits start over now.",
			tone: "done",
		});
		// The same click that already went through spent it.
		expect(answer("already_redeemed")).toEqual(answer("reset"));
		expect(answer("nothing_to_reset")).toEqual({
			text: "No limit needs a reset right now, so nothing was spent.",
			tone: "quiet",
		});
		expect(answer("no_credit")).toEqual({ text: "No resets left.", tone: "quiet" });
	});

	it("says why one failed", () => {
		expect(
			resetLine({
				status: "ok",
				data: {
					status: "refused",
					reason: "A reset for this account is already in progress. Wait for it to finish.",
				},
			})
		).toEqual({
			text: "Couldn't use a reset. A reset for this account is already in progress. Wait for it to finish.",
			tone: "failed",
		});
		expect(
			resetLine({ status: "error", error: { kind: "not_connected", device: "Mac mini" } })
		).toEqual({ text: "Couldn't use a reset. Mac mini isn't connected.", tone: "failed" });
		expect(resetLine({ status: "ok", data: { status: "done" } })).toEqual({
			text: "The device gave an answer MaxHQ doesn't know. Check the count before trying again.",
			tone: "failed",
		});
	});
});

describe("a count from Claude", () => {
	it("would show the way Codex's does, with no way to spend one here", () => {
		const claude = account({ id: "acct-claude", usage: usage(2) });
		expect(resetCredits(claude)).toBe(2);
		expect(resetCreditsLine(claude)).toBe("2 resets banked");
		const view = applySnapshot({
			seq: 1,
			entities: entities({
				accounts: [claude],
				links: [link({ id: "l", device: claude.device, protocol: RESET_CREDITS_SINCE })],
			}),
		});
		expect(canUseReset(view, claude)).toBe(false);
		// Nothing has reported one yet.
		expect(resetCredits({ ...claude, usage: usage(null) })).toBeNull();
	});
});

describe("the calls", () => {
	it("asks for one spend for the account", async () => {
		const asked: Request[] = [];
		const ask: Ask = async (request) => {
			asked.push(request);
			return { status: "ok", data: { status: "reset_credit", outcome: "reset" } } as never;
		};
		const calls = resetCreditCalls(ask);
		expect(await calls.useResetCredit("acct-codex")).toEqual({
			status: "ok",
			data: { status: "reset_credit", outcome: "reset" },
		});
		expect(asked).toEqual([{ kind: "use_reset_credit", account: "acct-codex" }]);
	});

	it("says the usage view opened in one request", async () => {
		const asked: Request[] = [];
		const ask: Ask = async (request) => {
			asked.push(request);
			return { status: "ok", data: null } as never;
		};
		expect(await resetCreditCalls(ask).usageOpened()).toEqual({ status: "ok", data: null });
		expect(asked).toEqual([{ kind: "usage_opened" }]);
	});

	it("spends a sample reset and empties the windows", async () => {
		let shown: Account | undefined = codex(2);
		const calls = mockResetCredits({
			get: (id) => (shown?.id === id ? shown : undefined),
			set: (next) => {
				shown = next;
			},
		});
		expect(await calls.useResetCredit("acct-codex")).toEqual({
			status: "ok",
			data: { status: "reset_credit", outcome: "reset" },
		});
		expect(shown?.usage?.reset_credits).toBe(1);
		expect(shown?.usage?.windows.map((w) => w.used_percent)).toEqual([0]);
		expect(shown?.usage?.reset_credit_expiry).toBeUndefined();
		await calls.useResetCredit("acct-codex");
		expect(await calls.useResetCredit("acct-codex")).toEqual({
			status: "ok",
			data: { status: "reset_credit", outcome: "no_credit" },
		});
		expect(shown?.usage?.reset_credits).toBe(0);
		expect((await calls.useResetCredit("acct-gone")).status).toBe("error");
	});

	it("spends the sample reset that expires soonest", async () => {
		let shown: Account | undefined = listed(2, [NOW + DAY, NOW + 9 * DAY]);
		const calls = mockResetCredits({
			get: (id) => (shown?.id === id ? shown : undefined),
			set: (next) => {
				shown = next;
			},
		});
		await calls.useResetCredit("acct-codex");
		expect(shown?.usage?.reset_credit_expiry).toEqual([NOW + 9 * DAY]);
		expect(await calls.usageOpened()).toEqual({ status: "ok", data: null });
	});
});

describe("a window's spends", () => {
	it("sends one spend however often it's pressed, then keeps its line", async () => {
		let answer: (result: Result<ActionOutcome>) => void = () => {};
		const sent: string[] = [];
		const spends = resetSpends({
			useResetCredit: (account) => {
				sent.push(account);
				return new Promise((resolve) => {
					answer = resolve;
				});
			},
		});
		const first = spends.spend("acct-codex");
		expect(spends.running("acct-codex")).toBe(true);
		expect(spends.store.getState().spends.get("acct-codex")).toEqual({ state: "running" });
		await spends.spend("acct-codex");
		expect(sent).toEqual(["acct-codex"]);

		answer({ status: "ok", data: { status: "reset_credit", outcome: "reset" } });
		await first;
		expect(spends.running("acct-codex")).toBe(false);
		expect(spends.store.getState().spends.get("acct-codex")).toEqual({
			state: "done",
			line: { text: "Reset used. This account's Codex limits start over now.", tone: "done" },
		});
	});

	it("shows a call that throws as a failed line", async () => {
		const spends = resetSpends({
			useResetCredit: () => Promise.reject(new Error("the window closed")),
		});
		await spends.spend("acct-codex");
		expect(spends.store.getState().spends.get("acct-codex")).toEqual({
			state: "done",
			line: { text: "Couldn't use a reset. Error: the window closed.", tone: "failed" },
		});
	});
});
