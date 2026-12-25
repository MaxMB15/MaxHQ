// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Claude's usage resets. You use one on Claude's own Usage page, which asks
// before it does, so the app opens that page and then checks the usage
// again. Claude tells no other program how many a login holds, so you can
// note yours: how many, and until when. The note stands beside Use a reset
// the way Codex's banked resets do, and goes at its date.

import type { Account, AccountId, AgentId, ResetNote, Timestamp, Usage } from "../bindings";
import { failureFrom } from "../data/failure";
import type { DataSource } from "../data/source";
import { formatDate, t } from "../i18n";
import { deviceSettingsOf } from "../settings/device-settings";
import { knowsClaudeResets, resetNoteOf } from "../settings/reset-notes";
import type { ViewState } from "../view/replica";
import { agentsOnAccount, deviceName, linkForDevice } from "../view/select";

import { formatAgo, formatClock } from "./format";
import { EXPIRY_WARNING, type ResetExpiryLine } from "./reset-credits";
import { type Subscription, subscriptions } from "./subscriptions";
import { usageAccounts } from "./usage-text";

/** Claude's Usage page, where a plan's resets are. */
export const CLAUDE_USAGE_URL = "https://claude.ai/settings/usage";

const DAY = 24 * 60 * 60 * 1000;

/** The most resets a note counts. */
export const MOST_RESETS = 99;

/** A plan's logins that hold resets: Claude's own subscription logins, each in its config folder. */
export const resetLogins = (plan: Pick<Subscription, "logins">): Account[] =>
	plan.logins.filter(
		(a) =>
			a.vendor === "claude" &&
			(a.login ?? "config_dir") === "config_dir" &&
			// An API key has no plan and no limits, so it has no resets either.
			(!!a.plan || (a.usage?.windows.length ?? 0) > 0)
	);

/** A plan that holds Claude resets, with the logins that do. */
export type ClaudePlan = { readonly account: Account; readonly logins: readonly Account[] };

/** The plan an account is on, when it holds Claude resets. */
export const resetPlanOf = (view: ViewState, account: AccountId): ClaudePlan | null => {
	const plan = subscriptions(usageAccounts(view)).find((one) =>
		one.logins.some((login) => login.id === account)
	);
	const logins = plan ? resetLogins(plan) : [];
	return plan && logins.length > 0 ? { account: plan.account, logins } : null;
};

/** What the button that opens the page says about itself: which login's resets to look for there. */
export const usagePageTitle = (account: Account): string =>
	account.email
		? t("Opens Claude's Usage page. Sign in there as {{email}}.", { email: account.email })
		: t("Opens Claude's Usage page.");

/** A plan's note, and the login it's on. */
export type NotedReset = { readonly note: ResetNote; readonly login: Account };

/** The resets you noted on a plan, on whichever of its logins has the note. */
export const notedReset = (
	view: ViewState,
	logins: readonly Account[],
	now: Timestamp
): NotedReset | null => {
	for (const login of logins) {
		const note = resetNoteOf(view, login.device, login.id, now);
		if (note) return { note, login };
	}
	return null;
};

/** The login a new note goes on, the Mac's own first, or why none can take one. */
export const noteHome = (
	view: ViewState,
	logins: readonly Account[]
):
	| { readonly login: Account; readonly blocked?: undefined }
	| { readonly blocked: string; readonly login?: undefined } => {
	const local = (a: Account) => linkForDevice(view, a.device)?.route.type === "local";
	const up = logins.filter((a) => linkForDevice(view, a.device)?.state.state === "connected");
	const keeps = up.filter((a) => knowsClaudeResets(view, a.device));
	const login = keeps.find(local) ?? keeps[0];
	if (login) return { login };
	const device = deviceName(view, (up[0] ?? logins[0])?.device ?? "");
	return {
		blocked: up[0]
			? t("Update maxd on {{device}} to note a reset.", { device })
			: t("{{error_device}} isn't connected.", { error_device: device }),
	};
};

/** When a note ends, such as "Thu 23:59", and with the date once it's a week or so out. */
const untilText = (until: Timestamp, now: Timestamp): string =>
	until - now < 6 * DAY
		? t("{{day}} {{time}}", {
				day: formatDate(until, { weekday: "short" }),
				time: formatClock(until),
			})
		: t("{{date}} {{time}}", {
				date: formatDate(until, { month: "short", day: "numeric" }),
				time: formatClock(until),
			});

/** The line of a note, such as "1 reset, until Thu 23:59", as banked Codex resets have theirs. */
export const noteLine = (note: ResetNote, now: Timestamp): ResetExpiryLine => {
	const { count, expires_at: until } = note;
	if (until == null) return { text: t("{{count, number}} reset", { count }), tone: "quiet" };
	return {
		text: t("{{count, number}} reset, until {{when}}", { count, when: untilText(until, now) }),
		tone: until - now < EXPIRY_WARNING ? "warn" : "quiet",
	};
};

/** A day and time in full with its time zone, such as "Thursday, December 24 at 23:59 PST". */
export const fullWithZone = (at: Timestamp): string =>
	formatDate(at, {
		weekday: "long",
		day: "numeric",
		month: "long",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
		timeZoneName: "short",
	});

/** What a note says on hover: when it ends in full, and that it's yours. */
export const noteTitle = (note: ResetNote): string =>
	note.expires_at == null
		? t("Your own note, with no end date. Click to change it.")
		: t("Your own note, until {{when}}. Click to change it.", {
				when: fullWithZone(note.expires_at),
			});

/** The last minute of the day `days` from now, where you are. */
const endOfDay = (now: Timestamp, days: number): Timestamp => {
	const day = new Date(now);
	return new Date(day.getFullYear(), day.getMonth(), day.getDate() + days, 23, 59).getTime();
};

/** The dates a new note offers before you pick one yourself. */
export const noteChoices = (
	now: Timestamp
): readonly { readonly id: string; readonly label: string; readonly until: Timestamp }[] => [
	{ id: "tonight", label: t("Tonight"), until: endOfDay(now, 0) },
	{ id: "week", label: t("In a week"), until: endOfDay(now, 7) },
];

/** What you noted, or null for no resets. */
export type NoteInput = { readonly count: number; readonly until: Timestamp | null };

/**
 * Keeps what you noted on the login's device, or takes the note away with
 * null. Says why it didn't go through, or null when it did.
 */
export const saveNote = (
	source: Pick<DataSource, "setDeviceSettings">,
	view: ViewState,
	login: Account,
	input: NoteInput | null
): Promise<string | null> => {
	const { device } = login;
	const settings = deviceSettingsOf(view, device);
	const others = settings.reset_notes.filter((note) => note.account !== login.id);
	const note = input && { account: login.id, count: input.count, expires_at: input.until };
	return failureFrom(() =>
		source.setDeviceSettings({
			device,
			...settings,
			reset_notes: note ? [...others, note] : others,
		})
	);
};

/** What a note becomes once you say whether a refill used one of its resets. */
export const afterRefill = (note: ResetNote, used: boolean): NoteInput | null => {
	const count = used ? note.count - 1 : note.count;
	return count > 0 ? { count, until: note.expires_at ?? null } : null;
};

/** How many percentage points lower a limit reads at least once it's refilled, as `maxd` has it. */
const DROP = 5;

/**
 * Whether `now` shows a limit refilled since `before`: it reads far lower
 * though its reset time hasn't come. Until then a limit only fills up.
 */
export const wasRefilled = (before: Usage | null, now: Usage | null): boolean =>
	!!before &&
	!!now &&
	now.checked_at > before.checked_at &&
	before.windows.some((was) => {
		if (was.resets_at !== null && was.resets_at <= now.checked_at) return false;
		const is = now.windows.find(
			(w) =>
				(w.scope ?? null) === (was.scope ?? null) && w.window_minutes === was.window_minutes
		);
		if (!is || was.used_percent === null || is.used_percent === null) return false;
		return was.used_percent - is.used_percent >= DROP && is.used_percent < was.used_percent / 2;
	});

/** The agents on these logins that wait for a limit. */
export const waitingAgents = (view: ViewState, logins: readonly AccountId[]): AgentId[] =>
	logins
		.flatMap((login) => agentsOnAccount(view, login))
		.filter((a) => a.activity.state === "waiting_for_limit_reset")
		.map((a) => a.id);

/** A refill the app saw after you opened the page, and the agents that waited for it. */
export type Refill = { readonly at: Timestamp; readonly waited: readonly AgentId[] };

/** How long the line about a refill stays. */
const TOLD_FOR = 10 * 60 * 1000;

/**
 * What a refill says, such as "Refilled just now. 2 agents went on.", or
 * null once it's old. One `maxd` marked on a note, at `marked`, stays until
 * you say whether it used a reset.
 */
export const refillLine = (
	view: ViewState,
	refill: Refill | undefined,
	marked: Timestamp | null,
	now: Timestamp
): string | null => {
	const seen = refill && now - refill.at <= TOLD_FOR ? refill : null;
	const at = seen?.at ?? marked;
	if (at === null) return null;
	const count = (seen?.waited ?? []).filter((id) => {
		const agent = view.tables.agent.get(id);
		return agent && agent.activity.state !== "waiting_for_limit_reset";
	}).length;
	const refilled = t("Refilled {{ago}}.", { ago: formatAgo(at, now) });
	return count > 0 ? `${refilled} ${t("{{count, number}} agent went on.", { count })}` : refilled;
};
