// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A long list you go through with the arrow keys, looking at each file on
// the way: what a search found and what changed. Only the rows you see are
// in the page. A click looks, and a double click or Enter goes there.

import { useVirtualizer } from "@tanstack/react-virtual";
import {
	type KeyboardEvent,
	type ReactNode,
	type Ref,
	useCallback,
	useImperativeHandle,
	useRef,
	useState,
} from "react";

import { cn } from "@/lib/utils";

const ROW = 22;

export type RowListHandle = { readonly focus: () => void };

export const RowList = <T,>({
	label,
	rows,
	keyOf,
	children,
	onOpen,
	onFold,
	onEscape,
	ref,
}: {
	label: string;
	rows: readonly T[];
	keyOf: (row: T) => string;
	/** Draws a row. */
	children: (row: T) => ReactNode;
	/** Opens a row. `stay` leaves your keys in the list. */
	onOpen: (row: T, stay: boolean) => void;
	/** Folds a row or unfolds it, and returns whether it's one that does. */
	onFold?: (row: T, open?: boolean) => boolean;
	onEscape?: () => void;
	ref?: Ref<RowListHandle>;
}) => {
	const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
	// What asks for your keys can come before the list draws again.
	const list = useRef<HTMLDivElement | null>(null);
	const mount = useCallback((element: HTMLDivElement | null) => {
		list.current = element;
		setScroller(element);
	}, []);
	const [current, setCurrent] = useState<string | null>(null);
	const at = current === null ? -1 : rows.findIndex((row) => keyOf(row) === current);
	// eslint-disable-next-line react-hooks/incompatible-library
	const virtualizer = useVirtualizer({
		count: rows.length,
		getScrollElement: () => scroller,
		estimateSize: () => ROW,
		overscan: 12,
		initialRect: { width: 260, height: 600 },
	});
	const go = (to: number) => {
		const next = Math.min(rows.length - 1, Math.max(0, to));
		const row = rows[next];
		if (!row) return;
		setCurrent(keyOf(row));
		virtualizer.scrollToIndex(next, { align: "auto" });
	};
	useImperativeHandle(ref, () => ({
		focus: () => {
			list.current?.focus();
			if (at < 0) go(0);
		},
	}));
	const onKeyDown = (event: KeyboardEvent) => {
		if (event.metaKey || event.ctrlKey || event.altKey) return;
		const row = rows[at];
		const page = Math.max(1, Math.floor((scroller?.clientHeight ?? ROW) / ROW) - 1);
		const to = {
			ArrowDown: at + 1,
			ArrowUp: at - 1,
			PageDown: at + page,
			PageUp: at - page,
			Home: 0,
			End: rows.length - 1,
		}[event.key];
		if (to !== undefined) go(to);
		else if (event.key === "Escape" && onEscape) onEscape();
		else if (!row) return;
		else if (event.key === "Enter") onOpen(row, false);
		else if (event.key === " ") onOpen(row, true);
		else if (event.key === "ArrowLeft") onFold?.(row, false);
		else if (event.key === "ArrowRight") onFold?.(row, true);
		else return;
		event.preventDefault();
	};
	return (
		<div
			ref={mount}
			role="listbox"
			aria-label={label}
			aria-activedescendant={at >= 0 ? `${label}-${at}` : undefined}
			tabIndex={0}
			onKeyDown={onKeyDown}
			className="group/list min-h-0 flex-1 overflow-x-hidden overflow-y-auto outline-none"
		>
			<div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
				{virtualizer.getVirtualItems().map((item) => {
					const row = rows[item.index];
					if (!row) return null;
					const key = keyOf(row);
					return (
						<div
							key={key}
							id={`${label}-${item.index}`}
							role="option"
							aria-selected={key === current}
							onClick={(event) => {
								setCurrent(key);
								// A second click keeps what the first one showed.
								if (event.detail > 1) return onOpen(row, false);
								if (!onFold?.(row)) onOpen(row, true);
							}}
							style={{ top: item.start, height: ROW }}
							className={cn(
								"absolute inset-x-0 flex cursor-default items-center gap-1.5 px-2 text-[12px] text-secondary-foreground select-none",
								key === current
									? "bg-accent group-focus/list:bg-selected group-focus/list:shadow-[inset_0_0_0_1px_var(--ring)]"
									: "hover:bg-accent"
							)}
						>
							{children(row)}
						</div>
					);
				})}
			</div>
		</div>
	);
};
