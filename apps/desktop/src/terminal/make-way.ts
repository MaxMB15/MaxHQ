// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// An open drawer folds to its tab bar while the agent waits for you in a
// pane too low for both, so what it asks shows. It stays open while the
// focus is in it, so nothing you type there goes anywhere else, and a click
// on the bar opens it again. When a press takes the focus away, it folds
// once you let go, as folding moves what you're pressing.

import { type RefObject, useLayoutEffect, useState } from "react";

/** How high a pane counts as low while something in it waits for you, as the `low` class has it. */
const LOW = 700;

/** Whether the pane around `frame` is low. One that isn't on screen isn't. */
const useLowPane = (frame: RefObject<HTMLElement | null>): boolean => {
	const [low, setLow] = useState(false);
	useLayoutEffect(() => {
		const pane = frame.current?.parentElement;
		if (!pane) return;
		const read = () => setLow(pane.clientHeight > 0 && pane.clientHeight <= LOW);
		read();
		const sizes = new ResizeObserver(read);
		sizes.observe(pane);
		return () => sizes.disconnect();
	}, [frame]);
	return low;
};

/**
 * Whether you're in one of the terminals in `frame`, or went on to its bar
 * from there. What a press does to the focus counts once the press is over.
 */
const useInUse = (frame: RefObject<HTMLElement | null>): boolean => {
	const [inUse, setInUse] = useState(false);
	useLayoutEffect(() => {
		const box = frame.current;
		if (!box) return;
		const off = new AbortController();
		const { signal } = off;
		const read = () => {
			const at = document.activeElement;
			const panel = at?.closest('[role="tabpanel"]') ?? null;
			setInUse((was) => box.contains(at) && (was || box.contains(panel)));
		};
		let pressed = false;
		read();
		box.addEventListener("focusin", () => pressed || read(), { signal });
		box.addEventListener(
			"focusout",
			(event) => {
				// Another app coming up isn't you going elsewhere.
				if (pressed || !document.hasFocus()) return;
				if (!(event.relatedTarget instanceof Node && box.contains(event.relatedTarget)))
					setInUse(false);
			},
			{ signal }
		);
		window.addEventListener("pointerdown", () => (pressed = true), { capture: true, signal });
		for (const end of ["pointerup", "pointercancel"])
			window.addEventListener(
				end,
				() => {
					pressed = false;
					// After the click this ends in.
					setTimeout(() => signal.aborted || read());
				},
				{ capture: true, signal }
			);
		return () => off.abort();
	}, [frame]);
	return inUse;
};

/**
 * Whether the drawer in `frame` is folded: while something in its pane
 * `waits`, unless it's in use or `wanted`, as when it's about to take the
 * focus.
 */
export const useMakesWay = (
	frame: RefObject<HTMLElement | null>,
	waits: boolean,
	wanted: boolean
): boolean => {
	const low = useLowPane(frame);
	const inUse = useInUse(frame);
	return waits && low && !inUse && !wanted;
};
