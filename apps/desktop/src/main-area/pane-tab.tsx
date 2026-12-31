// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The frame every pane's tab shares, and what a tab reads of its pane.

import type { DockviewPanelApi } from "dockview-react";
import {
	type ReactNode,
	type SVGProps,
	useCallback,
	useLayoutEffect,
	useRef,
	useSyncExternalStore,
} from "react";

import { CutText } from "@/components/ui/cut-text";
import { closePanel } from "@/layout/close-guard";
import { keyHint, SHORTCUTS } from "@/layout/shortcuts";
import { keepTabInSight } from "@/layout/tab-strip";
import { cn } from "@/lib/utils";
import { useI18n } from "@maxhq/shared/i18n";

type Disposable = { dispose: () => void };

/** A dockview value as React state, read again whenever `on` fires. */
export const useDockValue = <T,>(on: (notify: () => void) => Disposable, read: () => T): T => {
	const subscribe = useCallback(
		(notify: () => void) => {
			const listening = on(notify);
			return () => listening.dispose();
		},
		[on]
	);
	return useSyncExternalStore(subscribe, read);
};

/** Whether a pane's content shows. */
export const usePanelVisible = (api: DockviewPanelApi): boolean =>
	useDockValue(
		useCallback((notify) => api.onDidVisibilityChange(notify), [api]),
		() => api.isVisible
	);

/** An icon drawn from its paths. */
export const Icon = ({
	size = 13,
	children,
	...props
}: SVGProps<SVGSVGElement> & { size?: number }) => {
	useI18n();
	return (
		<svg
			aria-hidden="true"
			width={size}
			height={size}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth={2}
			strokeLinecap="round"
			{...props}
		>
			{children}
		</svg>
	);
};

/**
 * A tab's frame: what it starts with, its title, what follows, and a close
 * button. A middle click closes it too.
 */
export const PaneTab = ({
	api,
	title,
	visible,
	lead,
	strong,
	waiting,
	unsaved = false,
	titleClassName,
	children,
}: {
	api: DockviewPanelApi;
	title: string;
	visible: boolean;
	lead: ReactNode;
	strong?: boolean;
	waiting?: boolean;
	/** Shows a dot in place of the close button until you point at it. */
	unsaved?: boolean;
	titleClassName?: string;
	children?: ReactNode;
}) => {
	const { t } = useI18n();

	const middle = useRef(false);
	const frame = useRef<HTMLDivElement>(null);
	// dockview scrolls the strip to the shown tab before its title draws, so
	// the strip can stop short, and it leaves the tab where it is as the strip
	// gets narrower.
	useLayoutEffect(
		() => (visible && frame.current ? keepTabInSight(frame.current) : undefined),
		[visible]
	);
	return (
		<div
			ref={frame}
			data-needs-input={waiting ? "" : undefined}
			className="group/tab flex h-full items-center gap-[7px] pr-2 pl-3 select-none"
			onPointerDown={(e) => {
				middle.current = e.button === 1;
			}}
			onPointerUp={(e) => {
				if (middle.current && e.button === 1) closePanel({ id: api.id, api });
				middle.current = false;
			}}
			onPointerLeave={() => {
				middle.current = false;
			}}
		>
			{lead}
			<CutText
				text={title}
				// The open tab shows whole, beside its group's buttons.
				className={cn(
					"max-w-[clamp(6ch,calc(100cqw-240px),28ch)]",
					strong && "font-[650] text-foreground",
					titleClassName
				)}
			/>
			{children}
			<button
				type="button"
				aria-label={t("Close {{title}}", { title: title })}
				title={t("Close {{value1}}", { value1: keyHint(SHORTCUTS.close) })}
				className={cn(
					"group/close hit grid size-4 shrink-0 place-items-center rounded-[4px] text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:opacity-100",
					!visible && !unsaved && "opacity-0 group-hover/tab:opacity-100"
				)}
				onPointerDown={(e) => e.preventDefault()}
				onClick={(e) => {
					e.preventDefault();
					e.stopPropagation();
					closePanel({ id: api.id, api });
				}}
			>
				{unsaved ? (
					<span
						role="img"
						aria-label={t("Not saved yet")}
						className="size-2 rounded-full bg-foreground group-hover/close:hidden"
					/>
				) : null}
				<Icon
					size={10}
					strokeWidth={2.4}
					className={unsaved ? "hidden group-hover/close:block" : undefined}
				>
					<path d="M6 6l12 12M18 6L6 18" />
				</Icon>
			</button>
		</div>
	);
};
