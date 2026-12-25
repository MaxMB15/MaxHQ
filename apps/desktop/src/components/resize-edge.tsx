// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The edge you drag to make the panel it's in wider or narrower, such as
// the sidebar's right edge or a pull request's left one. An arrow key on it
// moves it too, and a double-click puts the default back.

import type { KeyboardEvent, PointerEvent } from "react";

import { followPointer } from "@/lib/drag";
import { cn } from "@/lib/utils";
import { useI18n } from "@maxhq/shared/i18n";

// How far an arrow key moves the edge.
const STEP = 16;

export const ResizeEdge = ({
	label,
	side,
	width,
	min,
	max,
	onDrag,
	onDone,
	onReset,
}: {
	label: string;
	/** The side of its panel it's on. */
	side: "left" | "right";
	/** The panel's width. One that shows narrower is measured as a drag starts. */
	width: number;
	min: number;
	max: number;
	/** Shows a width while you drag. */
	onDrag: (width: number) => void;
	/** Keeps a width: the one shown once a drag ends, or the one a key asks for. */
	onDone: (width?: number) => void;
	onReset: () => void;
}) => {
	const { t } = useI18n();
	const grows = side === "right" ? 1 : -1;
	const widthNow = (edge: HTMLElement) =>
		edge.parentElement?.getBoundingClientRect().width || width;

	const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
		if (e.button !== 0) return;
		e.preventDefault();
		const start = { x: e.clientX, width: widthNow(e.currentTarget) };
		followPointer(
			e,
			"col-resize",
			(m) => onDrag(start.width + grows * (m.clientX - start.x)),
			() => onDone()
		);
	};

	const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
		const by = { ArrowLeft: -STEP, ArrowRight: STEP }[e.key];
		if (by === undefined) return;
		e.preventDefault();
		onDone(widthNow(e.currentTarget) + grows * by);
	};

	return (
		<div
			role="separator"
			aria-orientation="vertical"
			aria-label={label}
			aria-valuenow={width}
			aria-valuemin={min}
			aria-valuemax={max}
			tabIndex={0}
			title={t("Drag to resize, double-click for the default width")}
			onPointerDown={onPointerDown}
			onDoubleClick={onReset}
			onKeyDown={onKeyDown}
			className={cn(
				"absolute inset-y-0 z-10 w-1.5 cursor-col-resize outline-none hover:bg-primary/40 focus-visible:bg-primary/60",
				side === "right" ? "-right-[3px]" : "-left-[3px]"
			)}
		/>
	);
};
