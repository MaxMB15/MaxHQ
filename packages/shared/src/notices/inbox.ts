// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The bell's inbox. Now is what the badge counts, read from the same
// selector, so the two always agree, and the bell's count follows Show the
// badge as the Dock's does. Earlier is the notification log the
// devices keep, newest first, a page at a time, less the notices about
// what an agent in Now still wants, which Now shows. Mark all as read,
// Clear and each row's Dismiss take Now rows out: a finished agent, or one
// with an update, is marked seen, and one that waits on you or failed is
// cleared on its
// device, so every screen and badge agrees. The agent keeps its card, and
// whatever it wants next counts again. Opening an agent marks its notices
// read through the source, wherever it opens.

import { t } from "../i18n";

import { createStore, type StoreApi } from "zustand/vanilla";

import {
	type AgentId,
	type AttentionKind,
	type DeviceId,
	type DeviceRestart,
	type Notice,
	type NoticeKind,
	type NoticePage,
	type Timestamp,
} from "../bindings";
import { ACTION_WORDS } from "../actions/actions";
import { endedTitle } from "../actions/card";
import { failureFrom } from "../data/failure";
import { describe } from "../data/request-source";
import type { CommandResult, DataSource } from "../data/source";
import {
	type BadgeItem,
	type BadgePrefs,
	type BadgeReason,
	badgeItems,
	wantingItems,
} from "../view/badge";
import type { ViewState } from "../view/replica";
import type { InboxStep } from "../view/inbox-actions";
import { deviceName } from "../view/select";

import { TOOL_NAME } from "../fleet/update-view";
import { mergeWaitText, pullOfWait } from "../pulls/waits";
import type { ShownPull } from "../ui/store";
import { cliUpdateText } from "./cli-update";
import { takesClear } from "./dismiss";
import { lowDiskText, showsInNow } from "./low-disk";
import type { NoticeCalls } from "./requests";
import { restartText } from "./restart";

/** How many more notices Show more brings. */
export const NOTICE_PAGE = 20;

/** One row in the bell's popover. */
export type InboxRow = {
	/** Tells rows apart, for a key. */
	readonly key: string;
	/** The agent it's about, or null for a notice about an account. */
	readonly agent: AgentId | null;
	/** The agent's title. */
	readonly title: string;
	/** Its project, or its device when it has none. */
	readonly place: string;
	/** What it wants, or what happened. */
	readonly what: string;
	/** When. */
	readonly at: Timestamp;
	/** Up to when a Dismiss clears a Now row, where that's past `at`. */
	readonly through?: Timestamp;
	/** Whether it shows the unread dot. */
	readonly unread: boolean;
	/** Why it counts, for a Now row. */
	readonly reason?: BadgeReason;
	/**
	 * Whether Mark all as read, Clear and Dismiss take it out of Now. Only a
	 * device whose maxd keeps a clear lets a waiting or failed row go.
	 */
	readonly dismissible: boolean;
	/**
	 * A line under the row: why it stays in Now, or that its agent still
	 * waits on you though you cleared it.
	 */
	readonly stays?: string;
	/** Whether the agent is gone, so the row can't open it. */
	readonly gone: boolean;
	/**
	 * What the notice under Earlier was about, so a row about no agent
	 * opens the right place: Accounts for a reset, the run's card for a
	 * run that waits for your review, the list of agents for a restart, the
	 * CLIs for one's update, the clean-up list for finished work or a disk
	 * that runs short, the PR for a merge that waits.
	 */
	readonly kind?: NoticeKind;
	/** The device that logged it, for a row under Earlier. */
	readonly device?: DeviceId;
	/** The agents a restart cut off, for a restart's row. */
	readonly restart?: DeviceRestart | null;
	/** The PR a merge wait's row opens. */
	readonly pull?: ShownPull | null;
};

/** What each kind of notice says happened. */
export const NOTICE_TEXT: Record<NoticeKind, () => string> = {
	question: () => t("Asking you a question"),
	permission: () => t("Asking for permission"),
	input: () => t("Needs input"),
	error: () => t("Reported an error"),
	finished: () => t("Finished its turn"),
	limit: () => t("Hit a usage limit"),
	resumed: () => t("Waited for the usage limit to reset"),
	reset_expiring: () => t("A banked reset expires soon"),
	update: () => t("Posted an update"),
	action: () => t("Asks you to do something"),
	action_expired: () => t("An action closed after nobody did it"),
	action_fell_back: () => t("Went with the fallback"),
	run_gate: () => t("A run waits for your review"),
	restart: () => t("Restarted while agents were busy"),
	cli_update: () => t("An agent CLI updated"),
	clean_up: () => t("Finished work to clean up"),
	low_disk: () => t("Getting low on disk space"),
	merge_wait: () => t("New commits arrived on a PR that merges by itself"),
};

/**
 * What a row about actions says, such as "To do: Plug your iPhone into
 * this Mac", with how many more there are.
 */
export const toDoRowText = (title: string, more = 0): string =>
	more > 0
		? t("To do: {{title}}, and {{count, number}} more", { title, count: more })
		: t("To do: {{title}}", { title });

/** What a notice in Earlier says happened, in the words of its kind. */
const noticeText = (notice: Notice): string => {
	const title = notice.summary?.trim();
	switch (notice.kind) {
		case "action":
			return title ? toDoRowText(title) : NOTICE_TEXT.action();
		case "action_expired":
			return title ? endedTitle("expired", title) : NOTICE_TEXT.action_expired();
		case "action_fell_back":
			return title ? endedTitle("fell_back", title) : NOTICE_TEXT.action_fell_back();
		case "restart":
			return notice.restart
				? restartText(notice.restart.resumed.length, notice.restart.stopped.length)
				: title || NOTICE_TEXT.restart();
		case "cli_update":
			return notice.cli_update
				? cliUpdateText(notice.cli_update)
				: title || NOTICE_TEXT.cli_update();
		case "low_disk":
			return notice.disk ? lowDiskText(notice.disk) : title || NOTICE_TEXT.low_disk();
		case "merge_wait":
			return (
				(notice.merge_wait && mergeWaitText(notice.merge_wait)) ||
				title ||
				NOTICE_TEXT.merge_wait()
			);
		default:
			return title || NOTICE_TEXT[notice.kind]();
	}
};

/** The kind of notice a prompt logs, by what it asks. */
export const promptNotice = (kind: AttentionKind | undefined): NoticeKind =>
	kind === "permission" || kind === "question" || kind === "error" || kind === "action"
		? kind
		: "input";

/**
 * The kind of notice the device logged when the agent began to count, or
 * null when it logged none, as for a CLI that exited.
 */
const noticeKindOf = (item: BadgeItem): NoticeKind | null => {
	const { agent, reason, attention } = item;
	if (reason === "finished") return "finished";
	if (reason === "update") return "update";
	if (reason === "failed" && agent.activity.state === "error") return null;
	return promptNotice(attention?.kind);
};

/** What a Now row says it wants, in the words its activity card uses. */
const nowText = (item: BadgeItem): string => {
	if (item.reason === "finished") return t("Done, not opened yet");
	if (item.reason === "update" && item.agent.update)
		return t("Update: {{message}}", { message: item.agent.update.message });
	const kind = noticeKindOf(item);
	if (kind === "action") {
		// The action it waits on, else the oldest it asked of you, by its title.
		const title = item.attention?.summary.trim();
		const more = Math.max(0, item.toDo.length - 1);
		return title ? toDoRowText(title, more) : ACTION_WORDS.bell;
	}
	return kind ? NOTICE_TEXT[kind]() : t("Stopped with an error");
};

/**
 * Why a reason outlasts Mark all as read, on a device whose maxd is too
 * old to keep a clear.
 */
const STAYS: Record<BadgeReason, (() => string) | null> = {
	waiting: () => t("Stays until you answer it"),
	failed: () => t("Stays until it runs again"),
	finished: null,
	update: null,
};

/** Whether marking the agent seen takes it out of Now, as for a finished turn or an update. */
const seenClears = (reason: BadgeReason | undefined): boolean =>
	reason === "finished" || reason === "update";

/**
 * The change that dismisses a Now row about something that waits on you or
 * failed, on every device, or null for any other row.
 */
export const clearStepOf = ({
	agent,
	dismissible,
	reason,
	at,
	through = at,
}: InboxRow): InboxStep | null =>
	dismissible && agent !== null && reason !== undefined && !seenClears(reason)
		? { agents: [agent], change: { change: "clear", through } }
		: null;

/** The agent's project, or its device. */
const placeOf = (view: ViewState, project: string | null | undefined, device: string) =>
	project || deviceName(view, device);

/** The Now rows: exactly what the badge counts for `counts`. */
export const nowRows = (
	view: ViewState,
	now: Timestamp,
	counts: readonly BadgeReason[]
): InboxRow[] =>
	badgeItems(view, now, counts).map((item) => {
		const { agent } = item;
		const workspace = view.tables.workspace.get(agent.workspace);
		const project = workspace?.project ? view.tables.project.get(workspace.project) : undefined;
		const device = workspace?.device ?? "";
		const dismissible = seenClears(item.reason) || takesClear(view, device);
		return {
			key: `now-${agent.id}`,
			agent: agent.id,
			title: agent.title || t("This agent"),
			place: placeOf(view, project?.name, device),
			what: nowText(item),
			at: item.since,
			through: item.through,
			unread: true,
			reason: item.reason,
			dismissible,
			stays: dismissible
				? undefined
				: noticeKindOf(item) === "action"
					? ACTION_WORDS.stays
					: STAYS[item.reason]?.(),
			gone: false,
		};
	});

/**
 * The number on the bell: how many Now rows there are, or null while Show
 * the badge is off, as the bell then shows no count and can't claim that
 * nothing needs you.
 */
export const bellCount = (rows: readonly InboxRow[], prefs: BadgePrefs): number | null =>
	prefs.show ? rows.length : null;

/**
 * Whether a notice is about what an agent in `items` still wants: of the
 * kind it logged then, logged since it began to count.
 */
const stillWanted = (items: readonly BadgeItem[]) => {
	const live = new Map(items.map((item) => [item.agent.id, item]));
	return (notice: Notice): boolean => {
		const item = notice.agent === null ? undefined : live.get(notice.agent);
		return item !== undefined && notice.at >= item.since && notice.kind === noticeKindOf(item);
	};
};

/**
 * The Earlier rows, one for each notice that's past. A notice about what
 * an agent in Now, for `counts`, still wants shows only there, so a prompt
 * waiting on you doesn't show twice. One about what an agent you cleared
 * from Now still wants says it waits on you in the agent.
 */
export const earlierRows = (
	view: ViewState,
	notices: readonly Notice[],
	now: Timestamp,
	counts: readonly BadgeReason[]
): InboxRow[] => {
	const items = wantingItems(view, now, counts);
	const live = stillWanted(items.filter((item) => !item.cleared));
	const waits = stillWanted(items.filter((item) => item.cleared));
	return notices
		.filter((notice) => !live(notice))
		.filter((notice) => !notice.disk || !showsInNow(view, notice.device, notice.disk))
		.map((notice) => ({
			key: noticeKey(notice),
			agent: notice.agent,
			// The place names the device an update's logged title does, and a
			// low disk's title is the device alone.
			title: notice.cli_update
				? TOOL_NAME[notice.cli_update.tool]
				: notice.disk
					? deviceName(view, notice.device)
					: notice.title,
			// A restart and a low disk name their device in the title already.
			place:
				notice.kind === "restart"
					? ""
					: notice.kind === "low_disk"
						? (notice.disk?.at ?? "")
						: placeOf(view, notice.project, notice.device),
			what: noticeText(notice),
			at: notice.at,
			unread: notice.read_at === null,
			dismissible: false,
			stays: waits(notice) ? t("Still waiting on you in the agent") : undefined,
			gone: notice.agent !== null && !view.tables.agent.has(notice.agent),
			kind: notice.kind,
			device: notice.device,
			restart: notice.restart ?? null,
			pull: notice.merge_wait ? pullOfWait(notice.merge_wait) : null,
		}));
};

/** Whether the log holds notices past the page. */
export const hasMore = (page: NoticePage): boolean => page.total > page.notices.length;

/** What the popover knows of the log. */
export type NoticeLogState = {
	/** The page shown, or null before the first one came. */
	readonly page: NoticePage | null;
	/** How many notices the page asks for. */
	readonly limit: number;
	/** Why the last call failed, until the next one works. */
	readonly failed: string | null;
	/** What Mark all as read or Clear takes away, until the devices have it. */
	readonly leaving: Leaving | null;
};

/** What Mark all as read or Clear does to the rows, before any device hears of it. */
export type Leaving = {
	readonly what: "read" | "clear";
	/** The Now rows that go, by `rowMark`. */
	readonly rows: ReadonlySet<string>;
	/** The notices the log showed then, by key, and when the oldest was. */
	readonly notices: ReadonlySet<string>;
	readonly since: Timestamp;
};

// A row and when it began to count, so what its agent wants next still shows.
const rowMark = (row: InboxRow): string => `${row.key}@${row.at}`;

const noticeKey = ({ device, id }: Notice): string => `${device}-${id}`;

/** Whether a notice came in after you pressed, so you haven't seen it. */
const cameSince = ({ notices, since }: Leaving, key: string, at: Timestamp): boolean =>
	at >= since && !notices.has(key);

/** The Now rows less the ones on their way out. */
export const stillNow = (
	rows: readonly InboxRow[],
	leaving: Leaving | null
): readonly InboxRow[] => (leaving ? rows.filter((row) => !leaving.rows.has(rowMark(row))) : rows);

/** The rows under Earlier as they'll be once `leaving` is done. */
export const stillEarlier = (
	rows: readonly InboxRow[],
	leaving: Leaving | null
): readonly InboxRow[] => {
	if (!leaving) return rows;
	return leaving.what === "clear"
		? rows.filter((row) => cameSince(leaving, row.key, row.at))
		: rows.map((row) => ({ ...row, unread: false }));
};

/** The log's store and the calls that change it. */
export type NoticeLog = {
	readonly store: StoreApi<NoticeLogState>;
	/** Fetches the page again, as many notices as it shows. */
	readonly load: () => Promise<void>;
	/** Fetches a page with {@link NOTICE_PAGE} more. */
	readonly more: () => Promise<void>;
	/**
	 * Takes each of the Now `rows` out, and marks every notice read or
	 * forgets them all. A device can't take that back, so only the bell
	 * shows it until `go`, and `back` puts the rows back. `earlier` gives
	 * the rows notices make under Earlier by then, since one that shows
	 * under Now can go from the log unseen.
	 */
	readonly leave: (
		what: Leaving["what"],
		rows: readonly InboxRow[],
		earlier: (notices: readonly Notice[]) => readonly InboxRow[]
	) => { readonly go: () => Promise<void>; readonly back: () => void };
	/**
	 * Marks what one Now row is about seen, and its agent's notices read. One
	 * that waits on you or failed also needs `clearStepOf`, which can be
	 * taken back.
	 */
	readonly dismiss: (row: InboxRow) => Promise<void>;
};

/** A log over `calls`, empty until the first load. */
export const createNoticeLog = (
	calls: NoticeCalls & Pick<DataSource, "markSeen" | "setInbox">,
	now: () => Timestamp = Date.now
): NoticeLog => {
	const store = createStore<NoticeLogState>(() => ({
		page: null,
		limit: NOTICE_PAGE,
		failed: null,
		leaving: null,
	}));
	const fetch = async (limit: number) => {
		const result = await calls.listNotices(limit);
		if (result.status === "ok") store.setState({ page: result.data, limit, failed: null });
		else store.setState({ limit, failed: describe(result.error) });
	};
	// Changes the page as the call will, before it answers.
	const change = (edit: (page: NoticePage) => NoticePage) => {
		const { page } = store.getState();
		if (page) store.setState({ page: edit(page) });
	};
	const settle = async (call: Promise<CommandResult>) => {
		const result = await call;
		// A refusal puts back what the devices really hold, and says why.
		if (result.status === "error") {
			await fetch(store.getState().limit);
			store.setState({ failed: describe(result.error) });
		}
	};
	// A finished agent, or one with an update, counts until you see it; one
	// that waits on you or failed is cleared on its device up to when it
	// began to count, so what it wants next counts again. The view hears
	// either at once.
	const takeOut = async (row: InboxRow) => {
		const { agent, dismissible, reason } = row;
		if (dismissible && agent !== null && seenClears(reason)) void calls.markSeen(agent);
		const step = clearStepOf(row);
		if (!step) return;
		const failure = await failureFrom(async () => {
			const [result] = await calls.setInbox([...step.agents], step.change);
			if (!result) throw new Error(t("It didn't go through."));
			return result;
		});
		if (failure) store.setState({ failed: failure });
	};
	const readUntil = (at: Timestamp, agent: AgentId | null) =>
		change((page) => {
			let marked = 0;
			const notices = page.notices.map((notice) => {
				if (notice.read_at !== null || (agent !== null && notice.agent !== agent)) {
					return notice;
				}
				marked += 1;
				return { ...notice, read_at: at };
			});
			const unread = agent === null ? 0 : Math.max(0, page.unread - marked);
			return { ...page, notices, unread };
		});
	return {
		store,
		load: () => fetch(store.getState().limit),
		more: () => fetch(store.getState().limit + NOTICE_PAGE),
		leave: (what, rows, earlier) => {
			const { page } = store.getState();
			const leaving: Leaving = {
				what,
				rows: new Set(rows.filter((row) => row.dismissible).map(rowMark)),
				notices: new Set(page?.notices.map(noticeKey)),
				since: page ? (page.notices.at(-1)?.at ?? 0) : now(),
			};
			store.setState({ leaving });
			// Another one may have begun since, which keeps its own rows out.
			const back = () => {
				if (store.getState().leaving === leaving) store.setState({ leaving: null });
			};
			const read = () => {
				readUntil(now(), null);
				return settle(calls.readNotices(null));
			};
			// A device forgets its whole log or none of it, so one that came
			// in during the Undo keeps the rest here too until you've seen it.
			const clear = async () => {
				await fetch(store.getState().limit);
				const { page, failed } = store.getState();
				if (failed !== null) return;
				const logged = earlier(page?.notices ?? []);
				if (logged.some((row) => cameSince(leaving, row.key, row.at))) {
					store.setState({
						failed: t(
							"Something new came in, so nothing under Earlier was cleared. Clear again once you've seen it."
						),
					});
					return;
				}
				change(() => ({ notices: [], total: 0, unread: 0 }));
				await settle(calls.clearNotices());
			};
			const go = async () => {
				await Promise.all([...rows.map(takeOut), what === "read" ? read() : clear()]);
				back();
			};
			return { go, back };
		},
		dismiss: async (row) => {
			if (row.agent === null) return;
			readUntil(now(), row.agent);
			if (row.dismissible && seenClears(row.reason)) void calls.markSeen(row.agent);
			await settle(calls.readNotices(row.agent));
		},
	};
};
