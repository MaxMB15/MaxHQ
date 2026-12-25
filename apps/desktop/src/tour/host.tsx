// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The tour over the window: the light around the control a step is about,
// with the rest dimmed, and the card beside it. The dimming only looks:
// every click goes through, so nothing that needs you is ever out of
// reach. With nothing to press, or a dialog in the way, the window stays
// bright and the card waits in the sidebar. It follows the page a few times
// a second and as it scrolls, since controls move, close and come back.
//
// By keyboard a step is done with the control's own key, which the card
// names. F6 goes to the card, Esc back to the control, and a step you
// started from the card hands its control the focus. What asks for a yes
// doesn't get it that way, since Return would then give one, and holding
// Return on the card counts once.

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { Spinner } from "@/agent-view/icons";
import { focusActivePane } from "@/agent-view/pane-focus";
import { useServices } from "@/app/services";
import { keyHint, type Shortcut, SHORTCUTS } from "@/layout/shortcuts";
import { focusNowhere } from "@/lib/focus";
import type { Edges } from "@/lib/place-beside";
import { cn } from "@/lib/utils";
import { newAgentOf } from "@/new-agent/store";
import { BUTTON, PRIMARY, SECONDARY } from "@/settings/controls";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import type { TourMark } from "@maxhq/shared/tour/marks";
import { TOUR_TITLE, type TourAct, type TourKey, type TourLook } from "@maxhq/shared/tour/tour";

import { DIALOG, marked, TOUR_CARD } from "./mark";
import { type CardPlace, type CardSide, placeCard } from "./place";
import { type TourCard, toursOf, useTour } from "./store";

/** How often the page is looked at, in milliseconds. Scrolling and resizing look at once. */
const LOOK_EVERY = 150;

/** How wide the card is beside a control, and the least it is in a narrow sidebar. */
const WIDTH = 316;
const NARROW = 232;

/** The room between a control and the light around it. */
const LIGHT = 5;

const START: Shortcut = { label: "↵", code: "Enter" };

/** The line that names a step's key. */
const keyLine = (key: TourKey): string => {
	switch (key) {
		case "new-agent":
			return translate("Or press {{key}}.", { key: keyHint(SHORTCUTS.newAgent) });
		case "start-agent":
			return translate("Or press {{key}}.", { key: keyHint(START) });
		case "changes":
			return translate("Or press {{key}}.", { key: keyHint(SHORTCUTS.changes) });
		case "next-waiting":
			return translate("Or press {{key}}.", { key: keyHint(SHORTCUTS.nextWaiting) });
		case "answer":
			return translate("By keyboard, {{key}} goes to it and Enter takes the main button.", {
				key: keyHint(SHORTCUTS.nextWaiting),
			});
	}
};

/** The controls where Return is a yes, which get the focus only from a key of yours. */
const ASKS: ReadonlySet<TourMark> = new Set(["answer", "plan", "confirm"]);

const FOCUSABLE =
	'[contenteditable="true"], button:not(:disabled), textarea, input, [tabindex="0"]';

/** Puts the focus on a step's control, or on the first thing in it that takes it. */
const focusControl = (look: TourLook): boolean => {
	const control = look.mark && marked(look.mark)[0];
	if (!control) return false;
	if (control.contains(document.activeElement)) return true;
	control.focus();
	if (document.activeElement !== control) control.querySelector<HTMLElement>(FOCUSABLE)?.focus();
	return control.contains(document.activeElement);
};

/** What's around the light: the dimming, lighter over a dialog's own backdrop, or nothing. */
type Dim = "full" | "soft" | null;

const DIM: Record<"full" | "soft", string> = {
	full: "0 0 0 200vmax var(--tour-dim)",
	soft: "0 0 0 200vmax var(--tour-dim-soft)",
};

// The lit control: a ring, and around it the dimming, one shadow as wide
// as any window. Neither takes a click.
const Light = ({ spot, dim }: { spot: Edges; dim: Dim }) => (
	<div
		aria-hidden
		data-tour-light={dim ?? "ring"}
		className="pointer-events-none fixed z-[132] rounded-[11px] transition-[left,top,width,height,box-shadow] duration-200 ease-out motion-reduce:transition-none"
		style={{
			left: spot.left - LIGHT,
			top: spot.top - LIGHT,
			width: spot.right - spot.left + 2 * LIGHT,
			height: spot.bottom - spot.top + 2 * LIGHT,
			boxShadow: [
				"0 0 0 1.5px var(--primary)",
				"0 0 0 5px color-mix(in srgb, var(--primary) 28%, transparent)",
				...(dim ? [DIM[dim]] : []),
			].join(", "),
		}}
	/>
);

const ARROW: Record<CardSide, string> = {
	right: "-left-[6.5px] border-t-0 border-r-0",
	left: "-right-[6.5px] border-b-0 border-l-0",
	bottom: "-top-[6.5px] border-r-0 border-b-0",
	top: "-bottom-[6.5px] border-t-0 border-l-0",
};

const Arrow = ({ place }: { place: CardPlace }) => {
	if (!place.side) return null;
	const upright = place.side === "left" || place.side === "right";
	return (
		<span
			aria-hidden
			className={cn(
				"absolute size-3 rotate-45 border border-hover-card-border bg-hover-card",
				ARROW[place.side]
			)}
			style={upright ? { top: place.arrow - 6 } : { left: place.arrow - 6 }}
		/>
	);
};

const Dots = ({ at, of }: { at: number; of: number }) => (
	<span aria-hidden className="flex items-center gap-1">
		{Array.from({ length: of }, (_, i) => (
			<span
				key={i}
				className={cn(
					"h-1.5 rounded-full transition-[width] duration-200 motion-reduce:transition-none",
					i === at ? "w-4 bg-primary" : i < at ? "w-1.5 bg-primary/55" : "w-1.5 bg-track"
				)}
			/>
		))}
	</span>
);

const QUIET = cn(BUTTON, "h-7 px-1.5 text-muted-foreground hover:text-foreground");
const SMALL = "h-7 px-2.5";

/** The card's words and buttons. */
const Body = ({ card }: { card: TourCard }) => {
	const { t } = useI18n();
	const tours = toursOf(useServices());
	const { look, at, of, last, lost, busy, problem } = card;
	const key = lost || look.key === undefined ? null : keyLine(look.key);
	// Finish here does what Skip would.
	const skips = !last && !look.buttons?.some(({ act }) => act === "finish");
	const press = (act: TourAct) => () => void tours.act(act);
	return (
		<>
			<div className="flex h-4 items-center justify-between gap-3">
				<span className="text-[11px] text-muted-foreground">
					{of === 0
						? t(TOUR_TITLE[card.tour])
						: t("Step {{at}} of {{of}}", { at: at + 1, of })}
				</span>
				{of === 0 ? null : <Dots at={at} of={of} />}
			</div>
			<div className="flex flex-col gap-1">
				<h2 className="flex items-center gap-2 text-[14px] font-[650] text-foreground-strong">
					{look.waits ? <Spinner size={11} /> : null}
					{look.title}
				</h2>
				<p className="text-[12.5px] leading-[18px] text-secondary-foreground">
					{key ? `${look.say} ${key}` : look.say}
				</p>
				{look.examples ? (
					<ul className="mt-1 flex flex-col gap-1">
						{look.examples.map((example) => (
							<li key={example}>
								<button
									type="button"
									className="w-full rounded-[7px] border border-track bg-subpanel px-2 py-1.5 text-left text-[12px] leading-4 text-foreground hover:bg-accent"
									onClick={() => tours.fill(example)}
								>
									{example}
								</button>
							</li>
						))}
					</ul>
				) : null}
				{lost ? (
					<p className="mt-1 text-[11.5px] leading-4 text-muted-foreground">
						{t("It isn't on screen now.")}
					</p>
				) : look.note ? (
					<p className="mt-1 text-[11.5px] leading-4 text-muted-foreground">
						{look.note}
					</p>
				) : null}
				{problem ? (
					<p
						role="alert"
						className="selectable mt-1 text-[11.5px] leading-4 text-status-error-text"
					>
						{problem}
					</p>
				) : null}
			</div>
			<div className="flex flex-wrap items-center justify-end gap-1.5">
				{skips ? (
					<button
						type="button"
						className={cn(QUIET, "mr-auto -ml-1.5")}
						onClick={tours.skip}
					>
						{t("Skip")}
					</button>
				) : null}
				{card.back ? (
					<button type="button" className={cn(SECONDARY, SMALL)} onClick={tours.back}>
						{t("Back")}
					</button>
				) : null}
				{lost ? (
					<button type="button" className={cn(PRIMARY, SMALL)} onClick={tours.goThere}>
						{t("Take me there")}
					</button>
				) : null}
				{look.buttons?.map(({ act, label, main }) => (
					<button
						key={act}
						type="button"
						disabled={busy}
						className={cn(main && !lost ? PRIMARY : SECONDARY, SMALL)}
						onClick={press(act)}
					>
						{label}
					</button>
				))}
			</div>
		</>
	);
};

const Card = ({ card }: { card: TourCard }) => {
	const { t } = useI18n();
	const services = useServices();
	const { look, at, of } = card;
	const box = useRef<HTMLElement>(null);
	const heard = useId();
	const [place, setPlace] = useState<CardPlace | null>(null);
	// Placed again when its words, its control or the window change, before it paints.
	useLayoutEffect(() => {
		const element = box.current;
		if (!element) return;
		const sized = (width: number) => {
			element.style.width = `${width}px`;
			return element.getBoundingClientRect();
		};
		const { spot, near, room, rest: foot, fields } = card;
		const sizes = {
			beside: sized(WIDTH),
			waiting: sized(foot ? Math.max(NARROW, foot.right - foot.left) : WIDTH),
		};
		const next = placeCard(spot ?? near, sizes, room, foot, fields);
		// What it's drawn with next, also when that's what it had.
		element.style.width = `${next.width}px`;
		setPlace(next);
	}, [card]);

	// A step that came up from the card, or out of nowhere, hands its control
	// the focus. One you did in the app leaves the focus where you work.
	const step = `${at} ${look.title}`;
	const inCard = useRef(false);
	useEffect(() => {
		if (!inCard.current && !focusNowhere()) return;
		const asks = look.mark !== undefined && ASKS.has(look.mark);
		if (asks || !focusControl(look)) box.current?.focus();
		// eslint-disable-next-line react-hooks/exhaustive-deps -- once for each step, not for each word
	}, [step]);

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			const inside = box.current?.contains(document.activeElement) === true;
			// The window's own F6 goes round its parts, the card one of them. A
			// dialog keeps that from hearing it, so from there this takes over.
			if (e.key === "F6" && !e.metaKey && !e.ctrlKey && !e.altKey) {
				const at = document.activeElement;
				if (!inside && !at?.closest(DIALOG)) return;
				e.preventDefault();
				e.stopPropagation();
				if (!inside) box.current?.focus();
				else if (!focusControl(look)) focusActivePane(services);
			} else if (e.key === "Escape" && inside) {
				e.preventDefault();
				e.stopPropagation();
				if (!focusControl(look)) focusActivePane(services);
			}
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [look, services]);

	return (
		<section
			ref={box}
			{...{ [TOUR_CARD]: "" }}
			// Kept from the screen reader's reach by no dialog: one that opens
			// hides the rest of the page, but not what's marked live.
			aria-live="off"
			aria-label={t("Tour: {{title}}", { title: t(TOUR_TITLE[card.tour]) })}
			aria-describedby={heard}
			tabIndex={-1}
			onFocus={() => {
				inCard.current = true;
			}}
			onBlur={({ relatedTarget }) => {
				if (relatedTarget !== null) inCard.current = false;
			}}
			className="fixed z-[150] flex max-w-[calc(100vw-24px)] flex-col gap-2.5 rounded-xl border border-hover-card-border bg-hover-card px-3.5 pt-3 pb-3 shadow-popup outline-none transition-[left,top] duration-200 ease-out focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
			style={{
				left: place?.left ?? 0,
				top: place?.top ?? 0,
				width: place?.width ?? WIDTH,
				visibility: place ? undefined : "hidden",
			}}
		>
			{place ? <Arrow place={place} /> : null}
			<Body card={card} />
			<p id={heard} role="status" className="sr-only">
				{[
					of > 0 ? t("Step {{at}} of {{of}}", { at: at + 1, of }) : null,
					look.title,
					look.say,
					look.key ? keyLine(look.key) : null,
					t("F6 goes to the tour's buttons."),
				]
					.filter(Boolean)
					.join(". ")
					.replaceAll("..", ".")}
			</p>
		</section>
	);
};

/** The tour, while one runs. */
export const TourHost = () => {
	const { t } = useI18n();
	const services = useServices();
	const tours = toursOf(services);
	const running = useTour((s) => s.run !== null);
	const card = useTour((s) => s.card);
	const refused = useTour((s) => s.refused);

	useEffect(() => {
		if (!running) return;
		const { look } = tours;
		let frame = 0;
		const soon = () => {
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(look);
		};
		const timer = setInterval(look, LOOK_EVERY);
		const stop = services.view.subscribe(soon);
		window.addEventListener("resize", soon);
		window.addEventListener("scroll", soon, { capture: true, passive: true });
		return () => {
			clearInterval(timer);
			cancelAnimationFrame(frame);
			stop();
			window.removeEventListener("resize", soon);
			window.removeEventListener("scroll", soon, { capture: true });
		};
	}, [running, services, tours]);

	// Held down, a Return that began on the card would go on in whatever the
	// next step or the tour's end gives the focus, such as a box with a request.
	useEffect(() => {
		let onCard = false;
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== "Enter") return;
			if (!e.repeat) onCard = document.activeElement?.closest(`[${TOUR_CARD}]`) != null;
			else if (onCard) {
				e.preventDefault();
				e.stopImmediatePropagation();
			}
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, []);

	// The form reads its draft as it opens, whichever way you opened it.
	useEffect(
		() =>
			newAgentOf(services).subscribe((now, before) => {
				if (now.open && now.opened !== before.opened) tours.fillForm();
			}),
		[services, tours]
	);

	const shown: TourCard | null = refused
		? {
				tour: refused.tour,
				look: {
					title: t("Nothing to show it on yet"),
					say: refused.reason,
					buttons: [{ act: "close", label: t("OK"), main: true }],
				},
				at: 0,
				of: 0,
				last: true,
				back: false,
				spot: null,
				press: null,
				inDialog: false,
				near: null,
				rest: null,
				fields: [],
				room: { width: window.innerWidth, height: window.innerHeight },
				lost: false,
				bright: true,
				busy: false,
				problem: null,
			}
		: card;
	if (!shown) return null;
	return createPortal(
		<>
			{shown.spot ? (
				<Light
					spot={shown.spot}
					dim={shown.bright ? null : shown.inDialog ? "soft" : "full"}
				/>
			) : null}
			{shown.press ? <Light spot={shown.press} dim={null} /> : null}
			<Card card={shown} />
		</>,
		document.body
	);
};
