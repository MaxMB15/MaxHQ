// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The microphone in every box you write in. A click starts it and another
// stops it, and holding it down records until you let go. While it listens
// it turns into bars that move with your voice and the time so far. It
// never takes the focus, so the caret stays where the words will land.

import type { DictationTarget } from "@maxhq/shared/speech/dictation";
import { t, useI18n } from "@maxhq/shared/i18n";
import { LoaderCircle, Mic } from "lucide-react";
import { type PointerEvent, useEffect, useRef, useState } from "react";
import { useStore } from "zustand";

import { useServices } from "@/app/services";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

import { ariaKeys, keyHint, SHORTCUTS } from "@/layout/shortcuts";

import { keepBox } from "./keys";
import { speechOf, useCanDictate } from "./store";

const BUTTON =
	"inline-flex h-7 shrink-0 items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** How often the button checks that you can see it, in milliseconds. */
const LOOK = 500;

/** Whether you can see `button`: it's on screen, and nothing is over it. */
const shows = (button: HTMLElement): boolean => {
	const { left, top, width, height } = button.getBoundingClientRect();
	const there = document.elementFromPoint(left + width / 2, top + height / 2);
	return there !== null && button.contains(there);
};

/** How many bars the level meter has, each one moment further back. */
const BARS = 8;

/** The level of the last moments, as bars that move along as you speak. */
const Bars = ({ level }: { level: number }) => {
	const [past, setPast] = useState<readonly number[]>(() => Array<number>(BARS).fill(0));
	// Each level is a new moment, also when it's as loud as the last one, so
	// the bars move with the clock below and not only with the voice.
	const latest = useRef(level);
	useEffect(() => {
		latest.current = level;
	}, [level]);
	useEffect(() => {
		const timer = setInterval(() => setPast((bars) => [...bars.slice(1), latest.current]), 80);
		return () => clearInterval(timer);
	}, []);
	return (
		<span aria-hidden className="inline-flex h-4 items-center gap-0.5">
			{past.map((loud, at) => (
				<span
					key={at}
					className="w-[2.5px] rounded-full bg-primary"
					style={{ height: `${Math.round(3 + loud * 13)}px` }}
				/>
			))}
		</span>
	);
};

/** The time since the recording started, such as 0:07. */
const Clock = () => {
	const [seconds, setSeconds] = useState(0);
	useEffect(() => {
		const began = performance.now();
		const timer = setInterval(
			() => setSeconds(Math.floor((performance.now() - began) / 1000)),
			250
		);
		return () => clearInterval(timer);
	}, []);
	return (
		<span className="text-xs tabular-nums">
			{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
		</span>
	);
};

/** The button for one box. Nothing where the app can't dictate. */
export const MicButton = ({
	target,
	hint = false,
	className,
}: {
	/** The box, the same object for as long as the box is there. */
	target: DictationTarget;
	/** Whether there's room to say that Escape cancels, beside it while it listens. */
	hint?: boolean;
	className?: string;
}) => {
	useI18n();
	const { dictation, window } = speechOf(useServices());
	const can = useCanDictate();
	const at = useStore(dictation.view, (view) =>
		view.target === target ? view.recording.at : "idle"
	);
	const level = useStore(dictation.view, (view) => (view.target === target ? view.level : 0));
	// A box that goes away takes its recording with it.
	useEffect(
		() => () => {
			if (dictation.view.getState().target === target) dictation.cancel();
		},
		[dictation, target]
	);
	const button = useRef<HTMLButtonElement>(null);
	// The microphone is on only while you can see that it is. The app looks
	// after the window and the screen, and this after the button in it: a tab
	// you leave, a pane you scroll or a dialog can hide it. It takes two looks,
	// as one can fall in the middle of a change.
	useEffect(() => {
		if (at !== "listening") return;
		let unseen = false;
		const timer = setInterval(() => {
			const seen = button.current !== null && shows(button.current);
			if (!seen && unseen) dictation.outOfSight(target);
			unseen = !seen;
		}, LOOK);
		return () => clearInterval(timer);
	}, [at, dictation, target]);
	useEffect(
		() => (can && button.current ? keepBox(button.current, target) : undefined),
		[can, target]
	);
	if (!can) return null;
	const keys = keyHint(SHORTCUTS.dictate);

	const down = (event: PointerEvent<HTMLButtonElement>) => {
		if (event.button !== 0) return;
		// The release counts wherever the pointer is by then.
		event.currentTarget.setPointerCapture?.(event.pointerId);
		window.setState({ refused: false });
		dictation.press(target);
	};
	const label =
		at === "listening"
			? t("Stop dictating")
			: at === "finishing"
				? t("Finishing")
				: t("Dictate");
	const control = (
		<Tooltip
			content={
				at === "finishing" ? null : (
					<>
						{label}
						{keys !== "" && (
							<span className="ml-1.5 text-[10.5px] text-muted-foreground">
								{keys}
							</span>
						)}
						{at === "idle" && (
							<span className="block text-muted-foreground">
								{t("Click, or hold it while you talk")}
							</span>
						)}
					</>
				)
			}
		>
			<button
				ref={button}
				type="button"
				aria-label={label}
				aria-keyshortcuts={ariaKeys(SHORTCUTS.dictate)}
				aria-pressed={at === "listening"}
				// Whatever folds the box away leaves it be while this is there.
				data-dictating={at === "idle" ? undefined : ""}
				// A press would take the focus, and with it the caret.
				onMouseDown={(event) => event.preventDefault()}
				onPointerDown={down}
				onPointerUp={() => dictation.release()}
				onPointerCancel={() => dictation.release()}
				// Return and Space on the button itself, which come without a pointer.
				onClick={(event) => {
					if (event.detail !== 0) return;
					window.setState({ refused: false });
					dictation.press(target);
					dictation.release();
				}}
				className={cn(
					BUTTON,
					at === "idle"
						? "w-7 text-secondary-foreground hover:bg-border hover:text-foreground"
						: "gap-[7px] border border-selected-ring bg-selected px-2 text-foreground",
					className
				)}
			>
				{at === "listening" ? (
					<>
						<Bars level={level} />
						<Clock />
					</>
				) : at === "finishing" ? (
					<LoaderCircle
						aria-hidden
						className="size-3.5 text-primary motion-safe:animate-spin"
					/>
				) : (
					<Mic aria-hidden className="size-[15px]" strokeWidth={1.9} />
				)}
			</button>
		</Tooltip>
	);
	return (
		<span className="inline-flex shrink-0 items-center gap-2">
			{hint && at === "listening" && (
				<span className="text-[11.5px] whitespace-nowrap text-muted-foreground">
					{t("Esc cancels")}
				</span>
			)}
			{control}
		</span>
	);
};
