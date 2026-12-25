// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The bell in the header and the inbox it opens. The bell counts what the
// Dock badge counts, and Now lists exactly those agents. With Show the badge
// off the bell shows no count, though Now still lists them. Earlier is the log
// of past notifications from every device, newest first. Opening the
// popover marks nothing read; opening an agent does, as Mark all as read
// does for every notification. It opens with focus on the first row, and Up
// and Down move between the rows. Mark all as read, Clear and each Now row's
// Dismiss take the rows out of Now, waiting and failed agents too, while
// each agent keeps its card. No device can take the first two back, so the
// rows go here at once and the devices hear of it when the Undo runs out. Now also lists each process an agent let run
// away, newest first, and the bell and the Dock count those rows too: they
// go the same way, and on every device, as `maxd` keeps their clears. Then
// comes a row for each run that waits for your review, which opens the
// run's card in the sidebar and stays until the run moves on, and one for
// each disk that's nearly full, which stays until there's room. A notice
// about an account, as before a banked reset expires, opens Accounts in
// Settings, and one about a run opens the card of the newest run that
// still waits.

import { formatNumber, t, useI18n } from "@maxhq/shared/i18n";

import { X } from "lucide-react";
import { type KeyboardEvent, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";

import { goToWaiting, openAgent } from "@/app/open-agent";
import { useServices, useSteadyView } from "@/app/services";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { useBadgePrefs } from "@/native/dock-badge";
import { openSettings, showDeviceCard } from "@/settings/store";
import { isRunawayRow, useRunawayRows } from "./runaway-rows";
import type { Timestamp } from "@maxhq/shared/bindings";
import { useNow } from "@maxhq/shared/lib/clock";
import {
	bellCount,
	createNoticeLog,
	earlierRows,
	hasMore,
	type InboxRow,
	type Leaving,
	nowRows,
	stillEarlier,
	stillNow,
} from "@maxhq/shared/notices/inbox";
import { openRunGates } from "@maxhq/shared/run-gates/gates";
import { runGateOfRow, runGateRows } from "@maxhq/shared/run-gates/rows";
import { formatAgoShort } from "@maxhq/shared/status/format";
import { noticesOf } from "@/sidebar/notices";
import { showRunGate } from "@/sidebar/run-gate-store";
import { offerUndo, undoNotice } from "@maxhq/shared/ui/inbox-notice";
import { needsYou } from "@maxhq/shared/view/select";
import { fullDiskRows } from "@maxhq/shared/notices/low-disk";
import { restartOf, restartOfNotice } from "@maxhq/shared/notices/restart";
import { showRestart } from "./restart-list";

/**
 * What the bell's screen reader label says: how many rows Now has, with no
 * count while the badge is off, and how many agents need you, as the
 * sidebar counts them. Now lists finished agents and more besides.
 */
export const bellLabel = (count: number | null, needing: number): string => {
	if (count === null) return t("Notifications");
	const words = [
		count === 0
			? t("No notifications")
			: t("{{countText}} notifications", { count, countText: formatNumber(count) }),
	];
	if (needing > 0) {
		words.push(
			t("{{countText}} agents need you", {
				count: needing,
				countText: formatNumber(needing),
			})
		);
	}
	return words.join(", ");
};

const BellIcon = () => (
	<svg
		aria-hidden
		width={17}
		height={17}
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		strokeWidth={1.8}
		strokeLinecap="round"
		strokeLinejoin="round"
	>
		<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0" />
	</svg>
);

const TEXT_BUTTON =
	"rounded-[5px] px-1.5 py-0.5 text-[11.5px] text-muted-foreground enabled:hover:bg-accent enabled:hover:text-foreground disabled:opacity-50";

// Marks a row's button, which Up and Down go between.
const ROW = "data-inbox-row";

/** Moves focus one row on, or one back. */
const stepRow = (event: KeyboardEvent<HTMLElement>): void => {
	if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
	const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(`[${ROW}]`)];
	const at = rows.findIndex((row) => row.parentElement?.contains(document.activeElement));
	const next = event.key === "ArrowDown" ? rows[at + 1] : rows[Math.max(at - 1, 0)];
	event.preventDefault();
	next?.focus();
};

/**
 * One row: the agent, where it runs, what it wants and when, with a Dismiss
 * that shows as you point at or tab to a row that can go.
 */
const Row = ({
	row,
	now,
	onOpen,
	onDismiss,
}: {
	row: InboxRow;
	now: Timestamp;
	onOpen: () => void;
	onDismiss?: () => void;
}) => (
	<li className="group relative">
		<button
			{...{ [ROW]: "" }}
			type="button"
			aria-disabled={row.gone || undefined}
			onClick={row.gone ? undefined : onOpen}
			className={cn(
				"grid w-full grid-cols-[10px_minmax(0,1fr)_auto] items-baseline gap-x-1.5 px-3.5 py-[7px] text-left outline-none focus-visible:bg-accent",
				onDismiss && row.dismissible && "pr-9",
				row.gone ? "cursor-default" : "hover:bg-accent"
			)}
		>
			<span
				aria-hidden
				className={cn("size-1.5 self-center rounded-full", row.unread && "bg-status-ready")}
			/>
			<span className="truncate text-[12.5px] font-medium text-foreground">{row.title}</span>
			<span className="text-[11px] text-muted-foreground tabular-nums">
				{formatAgoShort(row.at, now)}
			</span>
			<span className="col-start-2 col-end-4 truncate text-[11.5px] text-secondary-foreground">
				{row.place ? `${row.place} · ${row.what}` : row.what}
			</span>
			{row.stays || row.gone ? (
				<span className="col-start-2 col-end-4 text-[11px] text-muted-foreground">
					{row.gone ? t("This agent is gone") : row.stays}
				</span>
			) : null}
		</button>
		{onDismiss && row.dismissible ? (
			<button
				type="button"
				aria-label={t("Dismiss")}
				title={t("Dismiss")}
				onClick={onDismiss}
				className="absolute top-1/2 right-2.5 grid size-[20px] -translate-y-1/2 cursor-pointer place-items-center rounded-[5px] text-muted-foreground opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-border hover:text-foreground focus-visible:opacity-100"
			>
				<X aria-hidden size={11} strokeWidth={2.4} />
			</button>
		) : null}
	</li>
);

/** A section's heading, rows and empty state. */
const Section = ({
	title,
	rows,
	empty,
	now,
	onOpen,
	onDismiss,
}: {
	title: string;
	rows: readonly InboxRow[];
	empty: string;
	now: Timestamp;
	onOpen: (row: InboxRow) => void;
	onDismiss?: (row: InboxRow) => void;
}) => (
	<section aria-label={title} className="py-1">
		<h3 className="px-3.5 pt-1.5 pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
			{title}
		</h3>
		{rows.length === 0 ? (
			<p className="px-3.5 pb-1.5 text-[11.5px] text-muted-foreground">{empty}</p>
		) : (
			<ul>
				{rows.map((row) => (
					<Row
						key={row.key}
						row={row}
						now={now}
						onOpen={() => onOpen(row)}
						onDismiss={onDismiss && (() => onDismiss(row))}
					/>
				))}
			</ul>
		)}
	</section>
);

/** The bell, which opens the inbox. */
export const NotificationBell = () => {
	useI18n();

	const services = useServices();
	const view = useSteadyView();
	const prefs = useBadgePrefs((p) => p);
	const { counts } = prefs;
	const now = useNow(30_000);
	const log = useMemo(() => createNoticeLog(services.source), [services.source]);
	const { page, failed, leaving } = useStore(log.store);
	const [open, setOpen] = useState(false);

	const runaways = useRunawayRows(view, now, services.source);
	const gates = useMemo(() => runGateRows(view, now), [view, now]);
	const disks = useMemo(() => fullDiskRows(view), [view]);
	const notices = useMemo(() => nowRows(view, now, counts), [view, now, counts]);
	const current = useMemo(
		() => stillNow([...runaways.rows, ...gates, ...disks, ...notices], leaving),
		[runaways.rows, gates, disks, notices, leaving]
	);
	const earlier = useMemo(
		() => stillEarlier(earlierRows(view, page?.notices ?? [], now, counts), leaving),
		[view, page, now, counts, leaving]
	);
	const count = bellCount(current, prefs);
	const needing = useMemo(() => needsYou(view, now).length, [view, now]);
	const inbox = noticesOf(services);
	// The Undo stays offered after the popover closes, under the sidebar's list.
	const undoing = useStore(inbox.store, (s) => s.notice !== null) && leaving !== null;
	const list = useRef<HTMLDivElement>(null);
	const takeAway = (what: Leaving["what"]) => {
		const { go, back } = log.leave(what, [...runaways.rows, ...notices], (logged) =>
			earlierRows(services.view.getState().view, logged, Date.now(), counts)
		);
		offerUndo(inbox, what === "read" ? t("Marked all as read") : t("Cleared notifications"), {
			go: () => {
				runaways.clear(runaways.rows);
				void go();
			},
			back,
		});
	};

	const onOpenChange = (next: boolean) => {
		setOpen(next);
		if (next) void log.load();
	};
	const openRow = (row: InboxRow) => {
		setOpen(false);
		const gate = runGateOfRow(row);
		if (gate !== null) {
			showRunGate(services, gate);
			return;
		}
		if (row.kind === "restart" && row.device) {
			// A restart's notice opens the list of the agents it cut off, as
			// its notification does.
			const shown =
				restartOfNotice({ device: row.device, kind: row.kind, restart: row.restart }) ??
				restartOf(view, row.device);
			if (shown) showRestart(services, shown);
			return;
		}
		if (row.kind === "run_gate") {
			// A run's notice names no gate, so the newest that still waits
			// opens; one that moved on has nothing left to show.
			const newest = openRunGates(view).at(-1);
			if (newest) showRunGate(services, newest.id);
			return;
		}
		if ((row.kind === "clean_up" || row.kind === "low_disk") && row.device) {
			showDeviceCard(services, row.device, "clean-up");
			return;
		}
		if (row.kind === "cli_update") {
			openSettings(services, { kind: "clis", ...(row.device && { device: row.device }) });
			return;
		}
		if (row.kind === "merge_wait") {
			if (row.pull) services.ui.getState().openPull(row.pull);
			return;
		}
		if (row.agent === null) {
			openSettings(services, { kind: "page", at: "accounts" });
			return;
		}
		openAgent(services, row.agent);
		goToWaiting(services, row.agent);
	};
	// Rows that can go make both buttons work, though no notice is unread.
	const dismissible = current.some((row) => row.dismissible);
	const unread = (leaving === null && (page?.unread ?? 0) > 0) || dismissible;

	return (
		<Popover open={open} onOpenChange={onOpenChange}>
			<PopoverTrigger
				aria-label={bellLabel(count, needing)}
				title={t("Notifications")}
				className="relative grid size-[30px] place-items-center rounded-[7px] text-secondary-foreground hover:bg-secondary data-popup-open:bg-secondary"
			>
				<BellIcon />
				{count ? (
					// It starts at the bell's shoulder and grows away from it.
					<span
						aria-hidden
						className="absolute -top-1 left-[17px] h-[15px] min-w-[15px] rounded-lg bg-status-ready px-1 text-center text-[10px] leading-[15px] font-bold text-status-ready-foreground"
					>
						{formatNumber(count)}
					</span>
				) : null}
			</PopoverTrigger>
			<PopoverPopup
				side="bottom"
				align="end"
				sideOffset={6}
				// Not on Mark all as read, which a second Return would press.
				initialFocus={() =>
					list.current?.querySelector<HTMLElement>(`[${ROW}]`) ?? list.current
				}
				className="flex max-h-[min(560px,var(--available-height))] w-[380px] flex-col overflow-hidden rounded-xl border-input shadow-large"
			>
				<div className="flex items-center gap-1 border-b border-track px-3.5 pt-3 pb-2">
					<PopoverTitle className="mr-auto text-[13.5px] leading-tight font-[650] text-foreground">
						{t("Notifications")}
					</PopoverTitle>
					{/* One button, so a second Return takes back what the first did. */}
					<button
						type="button"
						disabled={!undoing && !unread}
						onClick={() => (undoing ? undoNotice(inbox) : takeAway("read"))}
						className={cn(TEXT_BUTTON, undoing && "font-semibold text-foreground")}
					>
						{undoing ? t("Undo") : t("Mark all as read")}
					</button>
					<button
						type="button"
						disabled={earlier.length === 0 && !dismissible}
						onClick={() => takeAway("clear")}
						className={TEXT_BUTTON}
					>
						{t("Clear")}
					</button>
				</div>
				<div
					ref={list}
					tabIndex={-1}
					onKeyDown={stepRow}
					className="min-h-0 overflow-y-auto outline-none"
				>
					<Section
						title={t("Now")}
						rows={current}
						empty={t("Nothing needs you right now")}
						now={now}
						onOpen={openRow}
						onDismiss={(row) =>
							isRunawayRow(row) ? runaways.clear([row]) : void log.dismiss(row)
						}
					/>
					<div className="mx-3.5 border-t border-track" />
					<Section
						title={t("Earlier")}
						rows={earlier}
						empty={page === null ? t("Loading…") : t("No notifications yet")}
						now={now}
						onOpen={openRow}
					/>
					{failed ? (
						<p role="alert" className="px-3.5 pb-2 text-[11px] text-status-error-text">
							{failed}
						</p>
					) : null}
					{page && hasMore(page) ? (
						<button
							type="button"
							onClick={() => void log.more()}
							className={cn(TEXT_BUTTON, "mx-2.5 mb-2")}
						>
							{t("Show more")}
						</button>
					) : null}
				</div>
				<div className="border-t border-track px-3.5 py-2">
					<button
						type="button"
						onClick={() => {
							setOpen(false);
							openSettings(services, { kind: "page", at: "notifications" });
						}}
						className="text-[11.5px] text-primary hover:underline"
					>
						{t("Notification settings")}
					</button>
				</div>
			</PopoverPopup>
		</Popover>
	);
};
