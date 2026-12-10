// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Lays the panes out in the same frame their area changes size.
//
// dockview watches its shell with a ResizeObserver but hands each size to
// requestAnimationFrame before it lays the panes out. While a window or the
// sidebar resizes, every frame then paints the panes at the size before, and
// their content catches up a frame later. A ResizeObserver callback runs
// before paint, so laying out from one here sizes the panes, and every
// observer inside them, before the frame is drawn. dockview's own pass then
// finds the size it would set and does nothing.

import type { DockviewApi } from "dockview-react";
import { type RefObject, useEffect } from "react";

/** Keeps the panes' layout in step with the size of the dock's shell. */
export const useDockSize = (api: DockviewApi | null, root: RefObject<HTMLElement | null>) => {
	useEffect(() => {
		const shell = root.current?.querySelector<HTMLElement>(":scope > .dv-shell");
		if (!api || !shell) return;
		const observer = new ResizeObserver(([entry]) => {
			// The same guards as dockview's: hidden, the size is 0 and laying out
			// would crush every pane to its minimum.
			if (!entry || !shell.offsetParent || !shell.isConnected) return;
			const width = Math.round(entry.contentRect.width);
			const height = Math.round(entry.contentRect.height);
			if (width === 0 || height === 0) return;
			api.layout(width, height);
		});
		observer.observe(shell);
		return () => observer.disconnect();
	}, [api, root]);
};
