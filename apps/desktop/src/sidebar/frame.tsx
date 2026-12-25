// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The sidebar's place in the window: its width, the edge you drag to
// change it, and the header button that hides and shows it. Dragging the
// edge or pressing an arrow key on it changes the width, and a
// double-click puts the default back. While you drag, only this frame and
// the header's start draw again, and the width is saved once you let go.

import { useI18n } from "@maxhq/shared/i18n";

import { PanelLeft, PanelLeftClose } from "lucide-react";
import type { ReactNode } from "react";

import { useServices } from "@/app/services";
import { ErrorBoundary } from "@/components/error-boundary";
import { ResizeEdge } from "@/components/resize-edge";
import { ariaKeys, keyHint, SHORTCUTS } from "@/layout/shortcuts";

import {
	clampWidth,
	DEFAULT_WIDTH,
	MAX_WIDTH,
	MIN_WIDTH,
	prefsOf,
	setPrefs,
	usePrefs,
} from "./prefs";
import { TOGGLE_ID, toggleSidebar } from "./toggle";

const SidebarEdge = () => {
	const { t } = useI18n();

	const services = useServices();
	const width = usePrefs((p) => p.width);
	const shown = () => prefsOf(services).getState().width;
	const save = (next = shown()) => setPrefs(services, { width: clampWidth(next) });
	return (
		<ResizeEdge
			label={t("Resize the sidebar")}
			side="right"
			width={width}
			min={MIN_WIDTH}
			max={MAX_WIDTH}
			onDrag={(next) => prefsOf(services).setState({ width: clampWidth(next) })}
			onDone={save}
			onReset={() => save(DEFAULT_WIDTH)}
		/>
	);
};

/** The sidebar's width, or null while it's hidden. */
export const useSidebarWidth = (): number | null => {
	const open = usePrefs((p) => p.open);
	const width = usePrefs((p) => p.width);
	return open ? width : null;
};

/** The sidebar at its width with its edge, or nothing while it's hidden. */
export const SidebarFrame = ({ children }: { children: ReactNode }) => {
	useI18n();

	const width = useSidebarWidth();
	if (width === null) return null;
	return (
		<div className="relative flex shrink-0" style={{ width }}>
			<ErrorBoundary
				part="sidebar"
				className="h-auto w-full border-r border-sidebar-border bg-sidebar px-4"
			>
				{children}
			</ErrorBoundary>
			<SidebarEdge />
		</div>
	);
};

/** The header's button that hides the sidebar and brings it back. */
export const SidebarToggle = () => {
	const { t } = useI18n();

	const services = useServices();
	const open = usePrefs((p) => p.open);
	const label = open ? t("Hide the sidebar") : t("Show the sidebar");
	const Icon = open ? PanelLeftClose : PanelLeft;
	return (
		<button
			id={TOGGLE_ID}
			type="button"
			aria-label={label}
			aria-keyshortcuts={ariaKeys(SHORTCUTS.sidebar)}
			title={`${label} ${keyHint(SHORTCUTS.sidebar)}`}
			onClick={() => toggleSidebar(services)}
			className="grid size-[30px] shrink-0 place-items-center rounded-[7px] text-secondary-foreground hover:bg-secondary"
		>
			<Icon aria-hidden size={16} strokeWidth={1.9} />
		</button>
	);
};
