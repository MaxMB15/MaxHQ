// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The cards at the top and the bottom of an agent's conversation, such as a
// port prompt, a process that uses too much memory or a stopped agent's
// Resume. They float over the conversation like popups, and it scrolls
// behind them. Or, as the Cards over the conversation setting says, each end
// has a strip of its own.
//
// Floating cards never hide text for good. What they cover is measured here
// and kept free at both ends of the list, which reads it with `useCovered`.
// So do the find bar and whatever scrolls something into view.
//
// They fold into one line with their names, which opens them. Where the ones
// at one end take more than a third of the conversation, the ones that can
// wait fold, and where the rest still take half, they do too. And while an
// approval, a question or an action shows in the conversation, they all fold,
// so nothing lies over what waits on you. Only a question of their own never
// does.
//
// A card marks its box with `data-card` and the name it folds into, and
// brings the space around it.

import { ChevronDown, ChevronUp } from "lucide-react";
import {
	createContext,
	type CSSProperties,
	type PointerEvent as ReactPointerEvent,
	type ReactNode,
	type Ref,
	type RefCallback,
	useCallback,
	useContext,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
	type WheelEvent as ReactWheelEvent,
} from "react";
import { flushSync } from "react-dom";

import { formatNumber, t as translate, useI18n } from "@maxhq/shared/i18n";

import { useServices } from "@/app/services";
import { cn } from "@/lib/utils";

import { floatingCards } from "./cards-pref";
import "./conversation-cards.css";

/** How far the cards reach over the conversation from its top and its bottom, in pixels. */
export type Covered = { readonly top: number; readonly bottom: number };

const NOTHING: Covered = { top: 0, bottom: 0 };

/** Tells what is inside how far the cards reach. */
export const CoveredContext = createContext<Covered>(NOTHING);

/** What cards cover of the conversation around this, nothing outside one. */
export const useCovered = (): Covered => useContext(CoveredContext);

const JumpPlaceContext = createContext<HTMLElement | null>(null);

/**
 * Where Jump to latest goes while cards float at the bottom: beside the line
 * they folded into, or on their top edge. Null without any.
 */
export const useJumpPlace = (): HTMLElement | null => useContext(JumpPlaceContext);

const WaitingContext = createContext<RefCallback<HTMLElement> | undefined>(undefined);

/** The ref of a card that waits on you, which folds the ones that float while it shows. */
export const useWaitingCard = (): RefCallback<HTMLElement> | undefined =>
	useContext(WaitingContext);

// The share of the conversation the cards at one end take before some fold.
const FOLD_PAST = 1 / 3;
// And before the ones that ask you something do too.
const ALL_PAST = 1 / 2;
// Cards no taller than this gain nothing by folding into a line.
const LINE = 48;

type End = keyof Covered;

/** Some cards, as last measured. */
type Measured = {
	/** What they're called. */
	readonly names: readonly string[];
	/** How tall they are, open. */
	readonly height: number;
};

const NONE: Measured = { names: [], height: 0 };

const measure = (cards: HTMLElement): Measured => ({
	names: [...cards.querySelectorAll<HTMLElement>("[data-card]")].map(
		(card) => card.dataset.card ?? ""
	),
	height: cards.offsetHeight,
});

const same = (a: Measured, b: Measured): boolean =>
	a.height === b.height && a.names.join("\n") === b.names.join("\n");

/**
 * The line cards fold into, and the way back once they're open. Without
 * `onToggle` it only says what waits.
 */
export const FoldLine = ({
	text,
	count,
	open = false,
	controls,
	onToggle,
}: {
	text: string;
	/** How many cards it stands for. */
	count: number;
	open?: boolean;
	controls?: string;
	onToggle?: () => void;
}) => {
	useI18n();
	const Icon = open ? ChevronUp : ChevronDown;
	const look =
		"flex h-7 min-w-0 flex-1 items-center gap-2 rounded-[10px] border border-input bg-card pr-2.5 pl-3 text-[12px] text-secondary-foreground";
	const words = (
		<>
			{count > 1 ? (
				<span className="grid h-4 min-w-4 shrink-0 place-items-center rounded-full bg-secondary px-1 text-[10.5px] font-semibold tabular-nums">
					{formatNumber(count)}
				</span>
			) : null}{" "}
			<span className="min-w-0 flex-1 truncate text-left">{text}</span>
		</>
	);
	if (!onToggle)
		return (
			<div data-card="" title={text} className={look}>
				{words}
			</div>
		);
	return (
		<button
			type="button"
			data-card=""
			aria-expanded={open}
			aria-controls={controls}
			title={open ? undefined : text}
			onClick={onToggle}
			className={cn(
				look,
				"cursor-pointer outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
			)}
		>
			{words}
			<Icon aria-hidden size={13} strokeWidth={2} className="shrink-0" />
		</button>
	);
};

/** Cards that can fold. Folded, they stay laid out out of sight, so it's known when they fit again. */
const Foldable = ({
	id,
	folded,
	opened,
	ref,
	children,
}: {
	id: string;
	folded: boolean;
	/** Whether you opened them, so they scroll rather than take the whole pane. */
	opened: boolean;
	ref: Ref<HTMLDivElement>;
	children: ReactNode;
}) => (
	<div
		id={id}
		className={cn(
			folded && "invisible absolute inset-x-0 top-0 h-0 overflow-hidden",
			opened && "max-h-[calc(var(--conversation)*0.4)] overflow-y-auto"
		)}
	>
		<div ref={ref}>{children}</div>
	</div>
);

/** The cards at one end of the conversation. */
const Cards = ({
	end,
	floats,
	room,
	waits,
	stays,
	asks,
	folds,
	onReach,
	onWheel,
	jumpPlace,
}: {
	end: End;
	floats: boolean;
	/** How tall the conversation is. */
	room: number;
	/** Whether something in the conversation that waits on you shows. */
	waits: boolean;
	/** The ones that never fold. */
	stays?: ReactNode;
	/** The ones that fold last. */
	asks?: ReactNode;
	/** The ones that fold first. */
	folds: ReactNode;
	/** Hears how far they reach over the conversation, with the space around them. */
	onReach: (end: End, reach: number) => void;
	onWheel: (event: ReactWheelEvent) => void;
	/** Hears where Jump to latest goes, when it goes with these. */
	jumpPlace?: RefCallback<HTMLElement>;
}) => {
	useI18n();
	const stack = useRef<HTMLDivElement>(null);
	const staying = useRef<HTMLDivElement>(null);
	const asking = useRef<HTMLDivElement>(null);
	const folding = useRef<HTMLDivElement>(null);
	const id = useId();
	const [open, setOpen] = useState(false);
	const [height, setHeight] = useState(0);
	const [asked, setAsked] = useState(NONE);
	const [others, setOthers] = useState(NONE);

	const together = asked.height + others.height;
	const all = floats && together > LINE && (waits || height + asked.height > room * ALL_PAST);
	const some = floats && others.height > LINE && height + together > room * FOLD_PAST;
	const line = all || some;
	const names = all ? [...asked.names, ...others.names] : others.names;
	// The next time they fold, they're shut again.
	if (open && !line) setOpen(false);

	const read = useCallback(() => {
		if (!stack.current || !staying.current || !asking.current || !folding.current) return;
		// Nothing measures in a pane that's out of sight, and it comes back as it was.
		if (stack.current.offsetWidth === 0) return;
		const asks = measure(asking.current);
		const folds = measure(folding.current);
		setHeight(staying.current.offsetHeight);
		setAsked((was) => (same(was, asks) ? was : asks));
		setOthers((was) => (same(was, folds) ? was : folds));
		onReach(end, stack.current.offsetHeight);
	}, [end, onReach]);
	// Again once some fold or open, which changes how far they reach.
	useLayoutEffect(read, [read, floats, all, some, open]);
	// The cards draw by themselves, so this hears them come, grow and go. The
	// list makes room in the same frame, before a card shows over its text.
	useEffect(() => {
		const inOneFrame = () => flushSync(read);
		const sizes = new ResizeObserver(inOneFrame);
		const names = new MutationObserver(inOneFrame);
		for (const { current } of [staying, asking, folding]) {
			if (!current) continue;
			sizes.observe(current);
			names.observe(current, {
				subtree: true,
				childList: true,
				attributeFilter: ["data-card"],
			});
		}
		return () => {
			sizes.disconnect();
			names.disconnect();
		};
	}, [read]);

	return (
		<div
			ref={stack}
			data-end={end}
			onWheel={onWheel}
			className={cn(
				"flex shrink-0 flex-col",
				floats && "pointer-events-none absolute inset-x-0 z-10",
				floats && (end === "top" ? "top-0" : "bottom-0")
			)}
		>
			{floats && jumpPlace && !line && height + together > 0 ? (
				<div
					ref={jumpPlace}
					className="absolute inset-x-0 bottom-[calc(100%-10px)] flex justify-center"
				/>
			) : null}
			<div ref={staying}>{stays}</div>
			<Foldable id={`${id}-asks`} folded={all && !open} opened={all && open} ref={asking}>
				{asks}
			</Foldable>
			{line ? (
				<div className={cn("px-7 pb-2", end === "top" && "pt-2")}>
					<div className="mx-auto flex max-w-[744px] items-center gap-2">
						<FoldLine
							text={open ? translate("Hide") : names.join(" · ")}
							count={names.length}
							open={open}
							controls={`${id}-asks ${id}-folds`}
							onToggle={() => setOpen(!open)}
						/>
						{jumpPlace ? (
							<div ref={jumpPlace} className="shrink-0 empty:hidden" />
						) : null}
					</div>
				</div>
			) : null}
			<Foldable id={`${id}-folds`} folded={line && !open} opened={line && open} ref={folding}>
				{folds}
			</Foldable>
		</div>
	);
};

/** Whether a card that waits on you shows in `scroller`, and the ref that tells of one. */
const useWaitsInView = (
	scroller: HTMLElement | null
): readonly [boolean, RefCallback<HTMLElement>] => {
	const [cards, setCards] = useState<readonly HTMLElement[]>([]);
	const [inView, setInView] = useState(false);
	const card = useCallback((element: HTMLElement | null) => {
		if (!element) return;
		setCards((all) => [...all, element]);
		return () => setCards((all) => all.filter((each) => each !== element));
	}, []);
	useEffect(() => {
		if (!scroller || cards.length === 0) return;
		// Where there's none, as in tests, nothing says a card shows.
		if (typeof IntersectionObserver === "undefined") return;
		const shown = new Set<Element>();
		const watch = new IntersectionObserver(
			(entries) => {
				for (const { target, isIntersecting } of entries)
					if (isIntersecting) shown.add(target);
					else shown.delete(target);
				setInView(shown.size > 0);
			},
			{ root: scroller }
		);
		for (const each of cards) watch.observe(each);
		return () => watch.disconnect();
	}, [scroller, cards]);
	return [inView && cards.length > 0, card];
};

const scrolls = (element: Element): boolean =>
	element.scrollHeight > element.clientHeight &&
	/auto|scroll/.test(getComputedStyle(element).overflowY);

/**
 * An agent's conversation, `children`, with the cards over its ends.
 * `scroller` is the element it scrolls in, which a wheel over a card scrolls
 * too.
 */
export const ConversationCards = ({
	top,
	stays,
	asks,
	folds,
	scroller,
	children,
}: {
	/** The cards at the top, which can fold. */
	top?: ReactNode;
	/** The cards at the bottom with a question an agent waits on, which never fold. */
	stays?: ReactNode;
	/** The cards at the bottom that ask you something else, or stand in for the composer. */
	asks?: ReactNode;
	/** The cards at the bottom that can wait. */
	folds?: ReactNode;
	scroller: HTMLElement | null;
	children: ReactNode;
}) => {
	const floats = floatingCards.use(useServices());
	const box = useRef<HTMLDivElement>(null);
	const [room, setRoom] = useState(0);
	const [reach, setReach] = useState(NOTHING);
	const [jumpPlace, setJumpPlace] = useState<HTMLElement | null>(null);
	const [waits, waitingCard] = useWaitsInView(scroller);
	const onReach = useCallback(
		(end: End, to: number) =>
			setReach((was) => (was[end] === to ? was : { ...was, [end]: to })),
		[]
	);

	const readRoom = useCallback(() => {
		// None in a pane that's out of sight, which comes back as it was.
		if (box.current?.offsetHeight) setRoom(box.current.offsetHeight);
	}, []);
	useLayoutEffect(readRoom, [readRoom]);
	useEffect(() => {
		if (!box.current) return;
		const sizes = new ResizeObserver(() => flushSync(readRoom));
		sizes.observe(box.current);
		return () => sizes.disconnect();
	}, [readRoom]);

	// The conversation isn't around the cards, so a wheel over one only gets
	// there from here. A list in a card scrolls itself.
	const onWheel = (event: ReactWheelEvent) => {
		if (!floats || !scroller || event.ctrlKey || !(event.target instanceof Element)) return;
		for (
			let at = event.target;
			at !== event.currentTarget && at.parentElement;
			at = at.parentElement
		)
			if (scrolls(at)) return;
		const { deltaY } = event;
		scroller.dispatchEvent(new WheelEvent("wheel", { deltaY, bubbles: true }));
		scroller.scrollBy(0, deltaY);
	};

	// Text you pick can run on under a card, so the pointer goes through the
	// cards until you let go.
	const onPointerDown = (event: ReactPointerEvent) => {
		const cards = box.current;
		if (event.button !== 0 || !cards) return;
		cards.dataset.picking = "";
		const over = new AbortController();
		const done = () => {
			delete cards.dataset.picking;
			over.abort();
		};
		for (const end of ["pointerup", "pointercancel", "blur"])
			window.addEventListener(end, done, { signal: over.signal });
	};

	const shared = { floats, room, waits, onReach, onWheel };
	return (
		<CoveredContext value={floats ? reach : NOTHING}>
			<JumpPlaceContext value={jumpPlace}>
				<WaitingContext value={waitingCard}>
					<div
						ref={box}
						data-cards={floats ? "floating" : "strips"}
						style={{ "--conversation": `${room}px` } as CSSProperties}
						className="relative flex min-h-0 flex-1 flex-col overflow-clip"
					>
						<Cards {...shared} end="top" folds={top} />
						<div
							onPointerDown={onPointerDown}
							className="relative flex min-h-0 flex-1 flex-col"
						>
							{children}
						</div>
						<Cards
							{...shared}
							end="bottom"
							stays={stays}
							asks={asks}
							folds={folds}
							jumpPlace={setJumpPlace}
						/>
					</div>
				</WaitingContext>
			</JumpPlaceContext>
		</CoveredContext>
	);
};
