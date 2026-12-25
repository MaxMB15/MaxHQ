// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// An account's banked rate-limit resets. Only Codex reports them: Claude
// Code's usage reply has a field for its own that has always been empty, and
// should a device ever read a count from it, it shows here the same way.
// Until then a Claude account's are the ones you noted, in `claude-reset`.
//
// The usage popover and the phone's Usage card say how many are banked
// under the account, and when the next one expires once maxd has listed
// them. On the desktop, Use reset spends one, which can't be undone, so it
// asks first and shows only where the account's device has a maxd that knows
// the request. Codex makes the request with its own sign-in on that device.

import { createStore } from "zustand/vanilla";

import { formatDate, t } from "../i18n";

import {
	RESET_CREDITS_SINCE,
	type Account,
	type AccountId,
	type ActionOutcome,
	type Timestamp,
} from "../bindings";
import type { Ask, Result } from "../data/request-source";
import { errorText } from "../timeline/store";
import type { ViewState } from "../view/replica";
import { linkForDevice } from "../view/select";

import { sentence } from "./format";

/** The banked reset calls of a data source. */
export type ResetCreditCalls = {
	/**
	 * Spends one of a Codex account's banked resets on the device whose
	 * login it is. Only the desktop app may: every other client is refused.
	 */
	readonly useResetCredit: (account: AccountId) => Promise<Result<ActionOutcome>>;
	/**
	 * Says the usage view opened, so each device lists when its banked
	 * Codex resets expire unless it did lately. It only hurries a read.
	 */
	readonly usageOpened: () => Promise<Result<null>>;
};

/** The banked reset calls, each one request over `ask`. */
export const resetCreditCalls = (ask: Ask): ResetCreditCalls => ({
	useResetCredit: (account) => ask({ kind: "use_reset_credit", account }),
	usageOpened: () => ask({ kind: "usage_opened" }),
});

/** How many resets a Codex or Claude account has banked, or null when nothing said. */
export const resetCredits = (account: Account): number | null =>
	account.vendor === "codex" || account.vendor === "claude"
		? (account.usage?.reset_credits ?? null)
		: null;

/** The quiet line under a Codex account, such as "2 resets banked", or none at 0. */
export const resetCreditsLine = (account: Account): string | undefined => {
	const count = resetCredits(account);
	if (count === null || count <= 0) return undefined;
	return t("{{count, number}} reset banked", { count });
};

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** How close the next expiry is when its line turns to the warning tone. */
export const EXPIRY_WARNING = 3 * DAY;

/** When a Codex account's banked resets expire, as far as Codex listed them. */
export type ResetExpiry = {
	/** How many are banked. */
	readonly count: number;
	/** The soonest listed expiry still to come, or null when none listed has one. */
	readonly next: Timestamp | null;
	/** How many of those listed never expire. */
	readonly never: number;
	/** How many Codex listed, which can be fewer than are banked. */
	readonly listed: number;
};

/**
 * When the account's banked resets expire, or null when none are banked or
 * maxd hasn't listed them for the count shown. A date already past is left
 * out, since the next check takes that reset off the count.
 */
export const resetExpiry = (account: Account, now: Timestamp): ResetExpiry | null => {
	const count = resetCredits(account);
	const listed = account.usage?.reset_credit_expiry;
	if (count === null || count <= 0 || !listed?.length) return null;
	let next: Timestamp | null = null;
	let never = 0;
	for (const at of listed) {
		if (at === null) never += 1;
		else if (at > now && (next === null || at < next)) next = at;
	}
	return { count, next, never, listed: Math.min(listed.length, count) };
};

/**
 * When `at` comes, as the expiry line says it: within the hour, in hours
 * under a day, in whole days under a week, and as a date after that, with
 * the year when it isn't this one. `only` says it's the one reset banked.
 */
const expiresText = (at: Timestamp, now: Timestamp, only: boolean): string => {
	const left = at - now;
	if (left < HOUR) return only ? t("Expires within the hour") : t("Next expires within the hour");
	if (left < DAY) {
		const count = Math.floor(left / HOUR);
		return only
			? t("Expires in {{count, number}} hours", { count })
			: t("Next expires in {{count, number}} hours", { count });
	}
	if (left < 7 * DAY) {
		const count = Math.floor(left / DAY);
		return only
			? t("Expires in {{count, number}} days", { count })
			: t("Next expires in {{count, number}} days", { count });
	}
	const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
	const date = formatDate(at, {
		month: "short",
		day: "numeric",
		...(sameYear ? {} : { year: "numeric" }),
	});
	return only ? t("Expires {{date}}", { date }) : t("Next expires {{date}}", { date });
};

/** The line under the banked count that says when they expire, and how it reads. */
export type ResetExpiryLine = {
	readonly text: string;
	/** `warn` when the next one expires within {@link EXPIRY_WARNING}. */
	readonly tone: "quiet" | "warn";
};

/**
 * When a Codex account's banked resets expire, such as "Next expires Dec
 * 14" or "Expires in 2 days", with those that never expire said plainly. A
 * list Codex cut short says how many it listed rather than guess the rest.
 * None when maxd hasn't listed them, as one from before protocol 72 never
 * does.
 */
export const resetExpiryLine = (account: Account, now: Timestamp): ResetExpiryLine | undefined => {
	const expiry = resetExpiry(account, now);
	if (!expiry) return undefined;
	const { count, next, never, listed } = expiry;
	const parts: string[] = [];
	if (next !== null) parts.push(expiresText(next, now, count === 1));
	if (next === null && never >= count) {
		parts.push(count === 1 ? t("Never expires") : t("None of them expire"));
	} else if (never > 0) {
		parts.push(t("{{count, number}} never expires", { count: never }));
	}
	if (parts.length === 0) return undefined;
	if (listed < count && account.vendor === "codex") {
		parts.push(
			t("Codex gave dates for {{listed, number}} of {{total, number}}", {
				listed,
				total: count,
			})
		);
	}
	const soon = next !== null && next - now < EXPIRY_WARNING;
	return { text: parts.join(" · "), tone: soon ? "warn" : "quiet" };
};

/**
 * Whether the account shows Use reset: a Codex login in its own folder with
 * a reset banked, on a device whose maxd can spend one.
 */
export const canUseReset = (view: ViewState, account: Account): boolean => {
	const count = resetCredits(account);
	if (account.vendor !== "codex" || count === null || count <= 0) return false;
	if ((account.login ?? "config_dir") !== "config_dir") return false;
	const protocol = linkForDevice(view, account.device)?.protocol ?? null;
	return protocol !== null && protocol >= RESET_CREDITS_SINCE;
};

/** What the confirm asks before a reset is spent. */
export const resetQuestion = (
	count: number
): { readonly title: string; readonly detail: string; readonly action: string } => ({
	title: t("Use a Codex reset?"),
	detail: t(
		"This spends 1 of your {{count, number}} banked resets and resets this account's Codex limits now. It can't be undone.",
		{ count }
	),
	action: t("Use reset"),
});

/** What the button says while a reset is being spent. */
export const resetRunning = (): string => t("Using a reset…");

/** The line a spend leaves, and how it reads. */
export type ResetLine = {
	readonly text: string;
	/** `done` once a reset was spent, `quiet` when none was, `failed` otherwise. */
	readonly tone: "done" | "quiet" | "failed";
};

/** The line a spend's answer leaves under the account. */
export const resetLine = (result: Result<ActionOutcome>): ResetLine => {
	const failed = (reason: string): ResetLine => ({
		text: t("Couldn't use a reset. {{reason}}.", { reason: sentence(reason) }),
		tone: "failed",
	});
	if (result.status === "error") return failed(errorText(result.error));
	const outcome = result.data;
	if (outcome.status === "refused") return failed(outcome.reason);
	if (outcome.status !== "reset_credit") {
		return {
			text: t(
				"The device gave an answer MaxHQ doesn't know. Check the count before trying again."
			),
			tone: "failed",
		};
	}
	switch (outcome.outcome) {
		// The same click already went through, so the reset is spent.
		case "reset":
		case "already_redeemed":
			return {
				text: t("Reset used. This account's Codex limits start over now."),
				tone: "done",
			};
		case "nothing_to_reset":
			return {
				text: t("No limit needs a reset right now, so nothing was spent."),
				tone: "quiet",
			};
		case "no_credit":
			return { text: t("No resets left."), tone: "quiet" };
	}
};

/** Where an account's spend stands: still out, or the line its answer left. */
export type ResetSpend =
	{ readonly state: "running" } | { readonly state: "done"; readonly line: ResetLine };

/** Each account's latest spend. */
export type ResetSpends = { readonly spends: ReadonlyMap<AccountId, ResetSpend> };

/**
 * The spends of one window, kept apart from the view that shows them so a
 * line outlives the popover closing. A second press while one is out sends
 * nothing.
 */
export const resetSpends = (calls: Pick<ResetCreditCalls, "useResetCredit">) => {
	const store = createStore<ResetSpends>(() => ({ spends: new Map() }));
	const put = (account: AccountId, spend: ResetSpend) =>
		store.setState((s) => ({ spends: new Map(s.spends).set(account, spend) }));
	return {
		store,
		/** Whether a spend for the account is out now. */
		running: (account: AccountId): boolean =>
			store.getState().spends.get(account)?.state === "running",
		/** Spends one of the account's resets, unless one is already out. */
		spend: async (account: AccountId): Promise<void> => {
			if (store.getState().spends.get(account)?.state === "running") return;
			put(account, { state: "running" });
			let result: Result<ActionOutcome>;
			try {
				result = await calls.useResetCredit(account);
			} catch (error) {
				result = { status: "error", error: { kind: "failed", message: String(error) } };
			}
			put(account, { state: "done", line: resetLine(result) });
		},
	};
};
