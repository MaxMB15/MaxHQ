// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A short label that opens over a control on hover or keyboard focus, for
// a control whose words folded away or don't say everything. Controls in
// one `TooltipGroup` open theirs at once after the first, so moving along
// a row doesn't wait at each one. A `MarkTooltip` is one label for the many
// marks of a chart or a calendar.

import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import type { ReactElement, ReactNode } from "react";

/** Lets the tooltips inside open at once while one of them is open. */
export const TooltipGroup = TooltipPrimitive.Provider;

/** How every tooltip looks, over the control it's for or `anchor`. */
export const TooltipPopup = ({
	side = "top",
	anchor,
	children,
}: Pick<TooltipPrimitive.Positioner.Props, "side" | "anchor" | "children">) => (
	<TooltipPrimitive.Portal>
		<TooltipPrimitive.Positioner
			side={side}
			anchor={anchor}
			sideOffset={6}
			collisionPadding={6}
			className="pointer-events-none z-[140] max-w-(--available-width)"
		>
			<TooltipPrimitive.Popup className="max-w-80 origin-(--transform-origin) rounded-md border bg-popover px-2 py-1 text-[11.5px] leading-snug wrap-anywhere text-popover-foreground shadow-md transition-[scale,opacity] data-ending-style:scale-98 data-ending-style:opacity-0 data-instant:duration-0 data-starting-style:scale-98 data-starting-style:opacity-0">
				{children}
			</TooltipPrimitive.Popup>
		</TooltipPrimitive.Positioner>
	</TooltipPrimitive.Portal>
);

/**
 * Shows `content` next to `children`, a control that takes a ref and its
 * props, such as a button or a menu's trigger. Without `content` it shows
 * nothing, and the control stays where it was, keeping its focus.
 */
export const Tooltip = ({
	content,
	side = "top",
	children,
}: {
	content: ReactNode;
	side?: TooltipPrimitive.Positioner.Props["side"];
	children: ReactElement;
}) => (
	<TooltipPrimitive.Root
		disabled={content === null || content === undefined || content === false}
	>
		<TooltipPrimitive.Trigger render={children} />
		<TooltipPopup side={side}>{content}</TooltipPopup>
	</TooltipPrimitive.Root>
);

/**
 * One tooltip for many marks, such as a calendar's days: it says `children`
 * over `anchor`, the mark you point at or that has the focus, at once and
 * with an arrow to it. The caller keeps which mark that is, so going from
 * one to the next draws only this again and none of the marks. Without an
 * anchor it shows nothing. It's dark in both themes, clear of the marks.
 */
export const MarkTooltip = ({
	anchor,
	children,
}: {
	anchor: Element | null;
	children: ReactNode;
}) => (
	<TooltipPrimitive.Root
		open={anchor !== null}
		// Esc still reaches the window the marks are in.
		onOpenChange={(_, details) => details.allowPropagation()}
	>
		<TooltipPrimitive.Portal>
			<TooltipPrimitive.Positioner
				anchor={anchor}
				sideOffset={8}
				collisionPadding={6}
				className="pointer-events-none z-[140] data-anchor-hidden:hidden"
			>
				<TooltipPrimitive.Popup className="rounded-md bg-tip px-2 py-1 text-[11.5px] leading-snug whitespace-nowrap text-tip-foreground shadow-md">
					{children}
					<TooltipPrimitive.Arrow className="size-2 rotate-45 bg-tip data-[side=bottom]:-top-1 data-[side=top]:-bottom-1" />
				</TooltipPrimitive.Popup>
			</TooltipPrimitive.Positioner>
		</TooltipPrimitive.Portal>
	</TooltipPrimitive.Root>
);
