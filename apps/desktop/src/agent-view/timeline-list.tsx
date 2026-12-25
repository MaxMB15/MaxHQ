// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The conversation, newest at the bottom, with only the rows in view in
// the page. It follows new output until you scroll up, keeps its place
// while older pages load above, and finds its place again when a pane is
// hidden and shown. A finished turn's steps can fold into one line, as the
// setting says, which opens on a click or a jump to something in it. Cards
// can float over the list's ends: what they cover stays free there, and is
// out of reach for whatever scrolls something into view.

import { useVirtualizer, type VirtualItem } from "@tanstack/react-virtual";
import { ArrowDown, CircleAlert } from "lucide-react";
import {
	type CSSProperties,
	type KeyboardEvent,
	memo,
	type ReactNode,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";

import type { AgentId, ItemId, Timestamp } from "@maxhq/shared/bindings";
import { isResting } from "@maxhq/shared/status/activity";
import { formatClock, plural } from "@maxhq/shared/status/format";
import type { TimelineState } from "@maxhq/shared/timeline/apply";
import { useFolding } from "@maxhq/shared/timeline/folding";
import { type Fold, isFoldRow } from "@maxhq/shared/timeline/folds";
import type { Timeline, TimelineStore } from "@maxhq/shared/timeline/store";

import { useServices, useView } from "@/app/services";
import { onReattach } from "@/layout/reattach";
import { visualItemHeight, visualsHeight } from "@/visuals/heights";
import { useVisualPages } from "@/visuals/pages";
import { visualVersions } from "@maxhq/shared/visuals/versions";
import { Spinner } from "./icons";
import { gapAbove, type RowKind } from "@maxhq/shared/agent-view/format";
import { useCovered, useJumpPlace } from "./conversation-cards";
import { estimateHeight, ItemBodyView } from "./item-row";
import { Divider } from "./items/notices";
import { TurnEnd, TurnSummaryRow } from "./items/turn-end";
import { TurnFold } from "./items/turn-fold";
import { type JumpTarget, registerJumpTarget } from "./jump";
import { PillSteps, PromptRail, usePromptSteps } from "./prompt-rail";
import { goToRequest, takeRequest, watchRequests } from "./request";
import { QUOTE_ROW } from "./selection";
import { stepsPref } from "./steps-pref";
import { cn } from "@/lib/utils";
import { t as translate, useI18n } from "@maxhq/shared/i18n";

// Within this many pixels of the end, scrolling down follows again.
const FOLLOW_WITHIN = 40;
// Within this many pixels of the top, the page before loads.
const LOAD_WITHIN = 600;
// A scroll this soon after a wheel, key or touch is yours.
const INTENT_MS = 250;
const PADDING_START = 18;
const PADDING_END = 12;

const UP_KEYS = new Set(["PageUp", "ArrowUp", "Home"]);
const SCROLL_KEYS = new Set(["PageUp", "ArrowUp", "Home", "PageDown", "ArrowDown", "End", " "]);

// What sits above the first item.
type Top = "more" | "error" | "start" | "none";

// Where a list was when it unmounted, by the timeline it showed. A
// timeline closed for good takes its place with it.
type Snapshot = {
	/** Without what cards covered at the top, which can differ by the next mount. */
	readonly offset: number;
	readonly measurements: VirtualItem[];
	readonly following: boolean;
	readonly seen: ItemId | null;
};

let snapshots = new WeakMap<Timeline, Snapshot>();

/** Forgets where every list was, for tests. */
export const clearSnapshots = () => {
	snapshots = new WeakMap();
};

const isTyping = (target: EventTarget) =>
	target instanceof HTMLElement &&
	(target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA");

// Space presses a button in a row instead of scrolling the list.
const pressesButton = (event: KeyboardEvent) =>
	event.key === " " &&
	event.target instanceof Element &&
	event.target.closest("button, summary, [role='button']") !== null;

// The items that came after `seen`, of the rows that show, from the end.
const countAfter = (
	rows: readonly string[],
	items: TimelineState["items"],
	seen: ItemId | null
): number => {
	const from = (seen !== null ? items.get(seen)?.ordinal : undefined) ?? -1;
	let count = 0;
	for (let i = rows.length - 1; i >= 0; i--) {
		const item = items.get(rows[i]!);
		if (!item) continue;
		if (item.ordinal <= from) break;
		count++;
	}
	return count;
};

// Whether you picked text in one of the items' rows, or have something in it focused.
const inUse = (items: ReadonlySet<ItemId>): boolean => {
	const picked = document.getSelection();
	const at = [document.activeElement];
	if (picked && !picked.isCollapsed)
		at.push(picked.anchorNode?.parentElement ?? null, picked.focusNode?.parentElement ?? null);
	return at.some((element) => {
		const item = element?.closest(`[${QUOTE_ROW}]`)?.getAttribute(QUOTE_ROW);
		return item != null && items.has(item);
	});
};

// What the row before one shows, for the space between them.
const useBefore = (store: TimelineStore, before: string | null): RowKind | null =>
	useStore(store, (s) => {
		if (before === null) return null;
		return isFoldRow(before) ? "fold" : (s.items.get(before)?.kind ?? null);
	});

const RowView = ({
	store,
	id,
	before,
	told,
	end,
}: {
	store: TimelineStore;
	id: ItemId;
	before: string | null;
	/** Whether a fold already says how long the turn this sums up took. */
	told: boolean;
	/** The turn's last row, when that folded and this is the last one left. */
	end: ItemId;
}) => {
	useI18n();
	const item = useStore(store, (s) => s.items.get(id));
	const previous = useBefore(store, before);
	if (!item) return null;
	return (
		<div
			data-quote-item={id}
			className="mx-auto max-w-[800px] px-7"
			style={{ paddingTop: gapAbove(item.kind, previous) }}
		>
			{item.kind === "turn_summary" ? (
				<TurnSummaryRow item={item} told={told} />
			) : (
				<>
					<ItemBodyView item={item} />
					<TurnEnd id={end} />
				</>
			)}
		</div>
	);
};

const Row = memo(RowView);

const FoldRowView = ({
	store,
	fold,
	before,
	onToggle,
}: {
	store: TimelineStore;
	fold: Fold;
	before: string | null;
	onToggle: (key: string) => void;
}) => {
	const previous = useBefore(store, before);
	return (
		<div
			className="mx-auto max-w-[800px] px-7"
			style={{ paddingTop: gapAbove("fold", previous) }}
		>
			<TurnFold fold={fold} onToggle={onToggle} />
		</div>
	);
};

const FoldRow = memo(FoldRowView);

const TopRow = ({
	top,
	timeline,
	startedAt,
}: {
	top: Top;
	timeline: Timeline;
	startedAt: Timestamp;
}) => {
	useI18n();
	const loading = useStore(timeline.store, (s) => s.loadingOlder);
	switch (top) {
		case "more":
			return (
				<div className="flex h-8 items-center justify-center gap-2 text-[11.5px] text-muted-foreground">
					{loading ? (
						<>
							<Spinner size={10} />
							{translate("Loading earlier items")}
						</>
					) : null}
				</div>
			);
		case "error":
			return (
				<div
					role="alert"
					className="flex h-8 items-center justify-center gap-2 text-[11.5px] text-status-error-text"
				>
					<CircleAlert size={12} strokeWidth={1.9} aria-hidden />
					{translate("Couldn't load earlier items.")}
					<button
						type="button"
						onClick={timeline.loadOlder}
						className="cursor-pointer rounded-sm px-1 text-foreground underline-offset-2 hover:underline"
					>
						{translate("Try again")}
					</button>
				</div>
			);
		case "start":
			return (
				<div className="mx-auto max-w-[800px] px-7 pb-1">
					<Divider icon={null}>
						{translate("Started in a terminal at ")}
						{formatClock(startedAt)}
						{translate(". History comes from the session file.")}
					</Divider>
				</div>
			);
		case "none":
			return <div />;
	}
};

const EndRow = ({ endedAt }: { endedAt: Timestamp | null }) => {
	useI18n();
	return (
		<div className="mx-auto max-w-[800px] px-7 pt-3">
			<Divider icon={null}>
				{endedAt !== null
					? translate("Session in the terminal ended at {{clock}}", {
							clock: formatClock(endedAt),
						})
					: translate("Session in the terminal ended")}
			</Divider>
		</div>
	);
};

const Status = ({ children, alert = false }: { children: ReactNode; alert?: boolean }) => {
	useI18n();
	return (
		<div
			role={alert ? "alert" : "status"}
			style={useCovered()}
			className="absolute inset-x-0 grid place-items-center px-7 text-center text-[12.5px] text-muted-foreground"
		>
			<div className="flex max-w-[420px] flex-col items-center gap-2">{children}</div>
		</div>
	);
};

type Props = {
	readonly agent: AgentId;
	readonly timeline: Timeline;
	/** Set for a session in a terminal, which MaxHQ only watches. */
	readonly observed: boolean;
	readonly startedAt: Timestamp;
	/** Set once the terminal session MaxHQ watched has ended. */
	readonly ended: boolean;
	/** When it ended, if maxd knows. */
	readonly endedAt: Timestamp | null;
	/** Set for a sub-agent that finished, whose history is all there is. */
	readonly finished?: boolean;
	/** Hears the element that scrolls, once it mounts, for what works on the rows. */
	readonly onScroller?: (scroller: HTMLElement | null) => void;
	/** Hears what lets a jump or a find go to an item, once the list mounts. */
	readonly onTarget?: (target: JumpTarget | null) => void;
};

const TimelineListView = ({
	agent,
	timeline,
	observed,
	startedAt,
	ended: down,
	endedAt,
	finished = false,
	onScroller,
	onTarget,
}: Props) => {
	useI18n();
	const { store } = timeline;
	const status = useStore(store, (s) => s.status);
	const error = useStore(store, (s) => s.error);
	const rows = useStore(store, (s) => s.rows);
	const steps = stepsPref.use(useServices());
	// An agent the view doesn't have is a sub-agent that finished.
	const resting = useView((s) => {
		const activity = s.view.tables.agent.get(agent)?.activity;
		return activity === undefined || isResting(activity);
	});
	const { folded, folding } = useFolding(store, steps, resting);
	const shown = folded.rows;
	const hasOlder = useStore(store, (s) => s.hasOlder);
	const loadingOlder = useStore(store, (s) => s.loadingOlder);

	const covered = useCovered();
	const jumpPlace = useJumpPlace();
	const [saved] = useState(() => snapshots.get(timeline));
	const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
	const [following, setFollowing] = useState(saved?.following ?? true);
	const [seen, setSeen] = useState<ItemId | null>(saved?.seen ?? null);
	const intentAt = useRef(0);
	const holding = useRef(false);
	// Where the last scroll left the list, to tell a step up from one down.
	const lastTop = useRef(0);
	// How far the list could scroll then, to tell when it got shorter.
	const lastMax = useRef(0);
	const latest = useRef({ following, seen, covered });

	const ready = status === "ready";
	const top: Top = hasOlder
		? error && !loadingOlder
			? "error"
			: "more"
		: observed
			? "start"
			: "none";
	const ended = observed && down;
	const keys = useMemo(
		() => [`:top:${top}`, ...shown, ...(ended ? [":end"] : [])],
		[top, shown, ended]
	);

	const pages = useVisualPages();
	const getItemKey = useCallback((index: number) => keys[index] ?? index, [keys]);
	const estimateSize = useCallback(
		(index: number) => {
			const key = keys[index];
			if (key === undefined || key.startsWith(":")) return 32;
			const item = store.getState().items.get(key);
			if (!item) return 90;
			if (item.kind === "agent_visual") {
				const items = store.getState().items;
				const page = pages.get(item.attachment.id);
				const folded = visualVersions(items).replacedBy(item.id) !== null;
				return (
					visualItemHeight(page?.status === "ready" ? page.html : undefined, folded) + 10
				);
			}
			const visuals = item.kind === "assistant_message" ? visualsHeight(item.text) : 0;
			return estimateHeight(item.kind) + visuals + 10;
		},
		[keys, pages, store]
	);

	// The app doesn't run the React compiler, and the virtualizer re-renders this itself.
	// eslint-disable-next-line react-hooks/incompatible-library
	const virtualizer = useVirtualizer({
		count: ready ? keys.length : 0,
		getScrollElement: () => scroller,
		estimateSize,
		getItemKey,
		overscan: 6,
		paddingStart: PADDING_START + covered.top,
		paddingEnd: PADDING_END + covered.bottom,
		scrollPaddingStart: covered.top,
		scrollPaddingEnd: covered.bottom,
		anchorTo: "end",
		// While following, any growth keeps the end in view. Otherwise the rows stay put.
		followOnAppend: following ? "auto" : false,
		scrollEndThreshold: following ? Number.POSITIVE_INFINITY : 1,
		initialOffset: saved && saved.offset + covered.top,
		initialMeasurementsCache: saved?.measurements,
		initialRect: { width: 800, height: 600 },
		directDomUpdates: true,
		// Nothing sticks inside a row that a transform moves, in WebKit, and a
		// waiting card's answers do.
		directDomUpdatesMode: "position",
	});

	// A message you send brings the end back into view.
	const last = rows.at(-1) ?? null;
	const [lastRow, setLastRow] = useState(last);
	if (last !== lastRow) {
		setLastRow(last);
		// The row you saw last can go, when the agent is taken back. What's
		// here then isn't new.
		if (seen !== null && rows.lastIndexOf(seen) < 0) setSeen(last);
		if (!following && last && store.getState().items.get(last)?.kind === "user_message") {
			setFollowing(true);
		}
	}

	useEffect(() => {
		latest.current = { following, seen, covered };
	});

	// Keep the place for the next mount on this timeline.
	useEffect(
		() => () => {
			const { following, seen, covered } = latest.current;
			snapshots.set(timeline, {
				offset: (virtualizer.scrollOffset ?? 0) - covered.top,
				measurements: virtualizer.takeSnapshot(),
				following,
				seen,
			});
		},
		[timeline, virtualizer]
	);

	// Also once the scroller mounts: a timeline that was already loaded is ready
	// on the first render, before there is anything to scroll. And once a turn
	// folds, which takes rows from above the end, or the cards over the list
	// change, which changes how much room it keeps for them.
	const foldCount = folded.folds.size;
	useLayoutEffect(() => {
		if (scroller && ready && following) virtualizer.scrollToEnd();
	}, [scroller, ready, following, foldCount, covered, virtualizer]);

	// A turn that ends while you read further up folds once you're back.
	useEffect(() => {
		if (following) folding.settle();
	}, [following, folding]);
	useEffect(() => {
		folding.watchUse((steps) => !latest.current.following || inUse(steps));
		return () => {
			const up = !latest.current.following;
			folding.watchUse(() => up);
		};
	}, [folding]);

	// Cards that come or go at the top move every row, so the scroll goes along and
	// what you read stays put. At the very top the rows move out from under them.
	const coveredTop = useRef(covered.top);
	useLayoutEffect(() => {
		if (!scroller) return;
		const by = covered.top - coveredTop.current;
		coveredTop.current = covered.top;
		if (by !== 0 && !following && scroller.scrollTop > 0) virtualizer.scrollBy(by);
	}, [covered.top, scroller, following, virtualizer]);

	const loadIfNearTop = useCallback(() => {
		const s = store.getState();
		if (!scroller || s.status !== "ready" || !s.hasOlder || s.loadingOlder || s.error) return;
		// A hidden list reads as scrolled to the top.
		if (scroller.clientHeight === 0) return;
		if (scroller.scrollTop < LOAD_WITHIN) timeline.loadOlder();
	}, [scroller, store, timeline]);

	useEffect(() => {
		loadIfNearTop();
	}, [loadIfNearTop, rows, hasOlder]);

	// A pane in a background tab leaves the page, and the browser forgets how far
	// its list was scrolled. The virtualizer doesn't see that and keeps the rows it
	// had, so when the list shows again, scroll it back to them. dockview also
	// takes a pane out and puts it straight back when its tab is clicked again,
	// which no resize shows, so that brings it back too. A list that only gets
	// shorter or taller, say when a strip opens above it, keeps its end in view
	// while it follows.
	useEffect(() => {
		if (!scroller) return;
		const restore = () => {
			if (scroller.clientHeight === 0) return;
			// The virtualizer reads its offset again a moment after a scroll, and in
			// a pane that has just left the page that's 0.
			if (latest.current.following) virtualizer.scrollToEnd();
			else virtualizer.scrollToOffset(lastTop.current);
			loadIfNearTop();
		};
		let hidden = false;
		let last = scroller.clientHeight;
		const observer = new ResizeObserver(() => {
			const height = scroller.clientHeight;
			if (height === 0) {
				hidden = true;
				return;
			}
			const changed = height !== last;
			last = height;
			if (hidden) {
				hidden = false;
				restore();
				return;
			}
			if (changed && latest.current.following) virtualizer.scrollToEnd();
		});
		observer.observe(scroller);
		const stop = onReattach(scroller, restore);
		return () => {
			observer.disconnect();
			stop();
		};
	}, [scroller, virtualizer, loadIfNearTop]);

	// A list that fits has nowhere to scroll, so it goes on following, unless
	// `growing` says it's about to get longer.
	const leaveEnd = useCallback(
		(growing: boolean) => {
			if (!following || !scroller) return;
			if (!growing && scroller.scrollHeight <= scroller.clientHeight + 1) return;
			// A scroll to the end goes on for a few frames, and would go to the new end.
			virtualizer.cancelScroll();
			// Before the next render, so output arriving now doesn't pull the view back down.
			virtualizer.setOptions({
				...virtualizer.options,
				followOnAppend: false,
				scrollEndThreshold: 1,
			});
			setFollowing(false);
			setSeen(store.getState().rows.at(-1) ?? null);
		},
		[following, scroller, store, virtualizer]
	);
	const stopFollowing = useCallback(() => leaveEnd(false), [leaveEnd]);

	// What a fold shows goes under its line, which stays where you clicked it.
	const toggleFold = useCallback(
		(key: string) => {
			leaveEnd(true);
			folding.toggle(key);
			// Once it's drawn, the end may still show, as in a list that fits.
			requestAnimationFrame(() =>
				requestAnimationFrame(() => {
					if (!scroller?.clientHeight) return;
					const { scrollHeight, clientHeight, scrollTop } = scroller;
					if (scrollHeight - clientHeight - scrollTop <= FOLLOW_WITHIN)
						setFollowing(true);
				})
			);
		},
		[folding, leaveEnd, scroller]
	);

	// A jump to a quote scrolls to its row. The latest keys and stop, since it
	// asks again over several frames.
	const keysRef = useRef(keys);
	const leaveEndRef = useRef(leaveEnd);
	useEffect(() => {
		keysRef.current = keys;
		leaveEndRef.current = leaveEnd;
	});
	useEffect(() => {
		if (!scroller || !onScroller) return;
		onScroller(scroller);
		return () => onScroller(null);
	}, [onScroller, scroller]);
	const target = useMemo<JumpTarget | null>(
		() =>
			scroller && {
				timeline,
				scroller,
				reveal: (item, align = "center") => {
					const index = keysRef.current.indexOf(item);
					if (store.getState().status !== "ready") return false;
					if (index < 0) {
						// In a fold, whose rows are here once it opens. The seek asks again.
						if (folding.openFor(item)) leaveEndRef.current(true);
						return false;
					}
					leaveEndRef.current(false);
					virtualizer.scrollToIndex(index, { align });
					return true;
				},
				hold: () => leaveEndRef.current(false),
			},
		[timeline, scroller, store, folding, virtualizer]
	);
	useEffect(() => {
		if (target) return registerJumpTarget(agent, target);
	}, [agent, target]);
	// Go to the card waiting on you when the composer, ⌘J or the bell asks.
	useEffect(() => {
		if (!target) return;
		let stop: (() => void) | null = null;
		const go = () => {
			const ask = takeRequest(agent);
			if (!ask) return;
			stop?.();
			stop = goToRequest(target, ask);
		};
		const unwatch = watchRequests(agent, go);
		go();
		return () => {
			unwatch();
			stop?.();
		};
	}, [agent, target]);
	useEffect(() => {
		if (!target || !onTarget) return;
		onTarget(target);
		return () => onTarget(null);
	}, [onTarget, target]);

	const jumpToLatest = () => {
		setFollowing(true);
		virtualizer.scrollToEnd();
	};

	const prompts = usePromptSteps({
		store,
		rows: shown,
		virtualizer,
		target,
		hasOlder,
		atEnd: () =>
			following ||
			(scroller !== null &&
				scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <=
					FOLLOW_WITHIN),
		hold: stopFollowing,
		toLatest: jumpToLatest,
	});
	const stepsShown = ready && prompts.shown;

	const onScroll = () => {
		if (!scroller) return;
		const max = scroller.scrollHeight - scroller.clientHeight;
		// Past the end only while the end bounces, which isn't a step up.
		const top = Math.min(scroller.scrollTop, max);
		// A list that got shorter takes the view with it to its new end, which
		// isn't a step up either.
		const pulledBack = max < lastMax.current && max - top <= 1;
		const up = top < lastTop.current && !pulledBack;
		lastTop.current = top;
		lastMax.current = max;
		const yours = holding.current || performance.now() - intentAt.current < INTENT_MS;
		// A trackpad starts a scroll up with small steps, each still near the
		// end. Following again on those would pull the view back down each time.
		if (yours && up) stopFollowing();
		else if (max - top <= FOLLOW_WITHIN) {
			if (!following) setFollowing(true);
		} else if (yours) {
			stopFollowing();
		}
		loadIfNearTop();
		prompts.refresh();
	};

	const onKeyDown = (event: KeyboardEvent) => {
		// Option+Up and Option+Down step from prompt to prompt.
		if (
			event.altKey &&
			!event.metaKey &&
			!event.ctrlKey &&
			(event.key === "ArrowUp" || event.key === "ArrowDown") &&
			!event.defaultPrevented &&
			!isTyping(event.target)
		) {
			event.preventDefault();
			prompts.step(event.key === "ArrowUp" ? -1 : 1);
			return;
		}
		if (
			event.defaultPrevented ||
			isTyping(event.target) ||
			pressesButton(event) ||
			!SCROLL_KEYS.has(event.key)
		)
			return;
		intentAt.current = performance.now();
		if (UP_KEYS.has(event.key)) stopFollowing();
	};

	// A scroll bar can be let go of anywhere, so this listens past the list. A click
	// on a row isn't a scroll, and the card it answers gets shorter right after.
	useEffect(() => {
		const letGo = () => {
			if (!holding.current) return;
			holding.current = false;
			intentAt.current = performance.now();
		};
		window.addEventListener("pointerup", letGo);
		window.addEventListener("pointercancel", letGo);
		return () => {
			window.removeEventListener("pointerup", letGo);
			window.removeEventListener("pointercancel", letGo);
		};
	}, []);

	const fresh = following ? 0 : countAfter(shown, store.getState().items, seen);
	const items = virtualizer.getVirtualItems();

	// With the cards at the bottom while some float there, which leave a narrow
	// pane room for the arrow alone.
	const pill =
		!following && ready ? (
			<div
				className={cn(
					"pointer-events-auto inline-flex h-7 items-center rounded-full border border-input bg-popover text-[12px] whitespace-nowrap text-foreground shadow-md",
					!jumpPlace && "absolute bottom-3 left-1/2 -translate-x-1/2",
					stepsShown && "pl-0.5 @max-[520px]:pl-0"
				)}
			>
				{stepsShown ? (
					<span className="contents @max-[520px]:hidden">
						<PillSteps steps={prompts} />
					</span>
				) : null}
				<button
					type="button"
					onClick={jumpToLatest}
					className="inline-flex h-full cursor-pointer items-center gap-1.5 rounded-full px-3 hover:bg-accent @max-[520px]:px-[7px]"
				>
					<ArrowDown size={13} strokeWidth={1.9} aria-hidden />
					<span className="@max-[520px]:sr-only">
						{fresh > 0 ? plural(fresh, "new item") : translate("Jump to latest")}
					</span>
				</button>
			</div>
		) : null;

	return (
		<div className="relative min-h-0 flex-1">
			<div
				ref={setScroller}
				tabIndex={0}
				role="region"
				aria-label={translate("Conversation")}
				onScroll={onScroll}
				onWheel={(event) => {
					intentAt.current = performance.now();
					if (event.deltaY < 0) stopFollowing();
				}}
				onTouchMove={() => {
					intentAt.current = performance.now();
				}}
				onKeyDown={onKeyDown}
				onPointerDown={(event) => {
					// The scroller itself, not a row, means its scroll bar.
					if (event.target === event.currentTarget) holding.current = true;
				}}
				style={
					{
						scrollPaddingTop: covered.top,
						scrollPaddingBottom: covered.bottom,
						// Where a waiting card's answers stick, clear of the cards over the end.
						"--covered-end": `${covered.bottom}px`,
					} as CSSProperties
				}
				className="absolute inset-0 overflow-x-hidden overflow-y-auto outline-none [overflow-anchor:none]"
			>
				{ready ? (
					<div ref={virtualizer.containerRef} className="relative w-full">
						{items.map((row) => {
							const key = String(row.key);
							const before = row.index > 1 ? (keys[row.index - 1] ?? null) : null;
							const fold = folded.folds.get(key);
							return (
								<div
									key={key}
									data-index={row.index}
									ref={virtualizer.measureElement}
									className="absolute left-0 isolate w-full"
								>
									{key.startsWith(":top:") ? (
										<TopRow
											top={top}
											timeline={timeline}
											startedAt={startedAt}
										/>
									) : key === ":end" ? (
										<EndRow endedAt={endedAt} />
									) : fold ? (
										<FoldRow
											store={store}
											fold={fold}
											before={before}
											onToggle={toggleFold}
										/>
									) : (
										<Row
											store={store}
											id={key}
											before={before}
											told={folded.told.has(key)}
											end={folded.ends.get(key) ?? key}
										/>
									)}
								</div>
							);
						})}
					</div>
				) : null}
			</div>
			{status === "loading" ? (
				<Status>
					<Spinner size={14} />
					{translate("Loading the conversation")}
				</Status>
			) : status === "failed" ? (
				<Status alert>
					<CircleAlert
						size={16}
						strokeWidth={1.9}
						aria-hidden
						className="text-destructive"
					/>
					<span className="text-foreground">
						{translate("Couldn't open the conversation.")}
					</span>
					{error ? <span className="select-text">{error}</span> : null}
				</Status>
			) : rows.length === 0 && !hasOlder ? (
				<Status>
					{finished
						? translate("MaxHQ found no history for this sub-agent.")
						: observed
							? translate("Nothing in the session file yet.")
							: translate("No messages yet. Send one below to start.")}
				</Status>
			) : null}
			{stepsShown ? <PromptRail steps={prompts} /> : null}
			{pill && jumpPlace ? createPortal(pill, jumpPlace) : pill}
		</div>
	);
};

/** The conversation, virtualized. Only the rows in view are in the page. */
export const TimelineList = memo(TimelineListView);
