// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Text on one line that's cut with "…" when it doesn't fit, and how the whole
// of it shows.
//
// `CutText` gives up the end that says the least: a name loses its end, a
// branch its start, and a path its folders before its file's name.
//
// One `CutTextHost` in the window shows a text whole on hover, and on focus of
// the control it's in, while it's cut. It does so for every element with the
// `truncate` class or a `line-clamp-` one, so nothing in the app is cut with no way to read it, and a
// list of a hundred rows costs no more than its text. One with a `title`, or
// in something with one, is left to that.

import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import { type HTMLAttributes, useEffect, useState } from "react";

import { cn } from "@/lib/utils";

import { TooltipPopup } from "./tooltip";

/** What stays when it's cut: how the text starts, how it ends, or the name at the end of a path. */
type Keep = "start" | "end" | "name";

/** How long the pointer rests on a cut text before the whole of it shows. */
const REST_MS = 450;

/** Text that's cut when it doesn't fit, and shows whole on hover and focus. */
export const CutText = ({
	text,
	keep = "start",
	whole,
	className,
	...props
}: {
	text: string;
	keep?: Keep;
	/** What shows on hover, when that's more than `text`, such as the path of a file's name. */
	whole?: string;
} & Omit<HTMLAttributes<HTMLSpanElement>, "children" | "title">) => {
	const mark = { ...props, "data-cut-text": whole ?? text };
	const at = keep === "name" ? text.lastIndexOf("/") + 1 : 0;
	if (keep === "end")
		return (
			// Laid out from the right, so "…" takes the start. The text itself still
			// reads from the left.
			<span {...mark} dir="rtl" className={cn("block min-w-0 truncate text-left", className)}>
				<bdi dir="ltr">{text}</bdi>
			</span>
		);
	if (at > 0 && at < text.length)
		return (
			<span {...mark} className={cn("flex min-w-0", className)}>
				<span className="truncate">{text.slice(0, at)}</span>
				<span className="max-w-full shrink-0 truncate">{text.slice(at)}</span>
			</span>
		);
	return (
		<span {...mark} className={cn("block min-w-0 truncate", className)}>
			{text}
		</span>
	);
};

const CLAMPED = '[class*="line-clamp-"]';
const CUT = `[data-cut-text], .truncate, ${CLAMPED}`;

const wholeOf = (el: HTMLElement): string => el.dataset.cutText ?? el.textContent.trim();

// Whether hovering it tells more than what shows.
const isCut = (el: HTMLElement): boolean =>
	(el.dataset.cutText !== undefined && el.dataset.cutText !== el.textContent) ||
	(([el, ...el.children].some((part) => part.scrollWidth > part.clientWidth + 1) ||
		(el.matches(CLAMPED) && el.scrollHeight > el.clientHeight + 1)) &&
		el.closest("[title]") === null);

// The cut text the pointer is on, or the first one in what has the focus.
const cutAt = (target: EventTarget | null, focused: boolean): HTMLElement | null => {
	if (!(target instanceof Element)) return null;
	// A path's folders and its file's name are each cut, in one text.
	const on = target.closest<HTMLElement>("[data-cut-text]") ?? target.closest<HTMLElement>(CUT);
	if (on) return isCut(on) ? on : null;
	if (!focused || !target.matches(":focus-visible")) return null;
	return [...target.querySelectorAll<HTMLElement>(CUT)].find(isCut) ?? null;
};

/** Shows a cut text whole. The window has one, for everything in it. */
export const CutTextHost = () => {
	const [open, setOpen] = useState(false);
	// Kept while it closes, so it doesn't fade out empty.
	const [shown, setShown] = useState<{ el: HTMLElement; text: string } | null>(null);
	useEffect(() => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		let next: HTMLElement | null = null;
		const show = (el: HTMLElement | null) => {
			if (el === next) return;
			clearTimeout(timer);
			next = el;
			setOpen(false);
			if (!el) return;
			timer = setTimeout(() => {
				if (!el.isConnected) return;
				setShown({ el, text: wholeOf(el) });
				setOpen(true);
			}, REST_MS);
		};
		const hover = (e: PointerEvent) =>
			show(e.pointerType === "touch" ? null : cutAt(e.target, false));
		const focus = (e: FocusEvent) => show(cutAt(e.target, true));
		const hide = () => show(null);
		document.addEventListener("pointerover", hover);
		document.addEventListener("focusin", focus);
		document.addEventListener("focusout", hide);
		document.addEventListener("pointerdown", hide, true);
		document.addEventListener("keydown", hide, true);
		document.addEventListener("scroll", hide, true);
		return () => {
			clearTimeout(timer);
			document.removeEventListener("pointerover", hover);
			document.removeEventListener("focusin", focus);
			document.removeEventListener("focusout", hide);
			document.removeEventListener("pointerdown", hide, true);
			document.removeEventListener("keydown", hide, true);
			document.removeEventListener("scroll", hide, true);
		};
	}, []);
	return (
		<TooltipPrimitive.Root open={open}>
			<TooltipPopup anchor={shown?.el}>
				<span className="whitespace-pre-line">{shown?.text}</span>
			</TooltipPopup>
		</TooltipPrimitive.Root>
	);
};
