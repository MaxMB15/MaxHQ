// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The left column: a switch between projects and devices, the programs
// devices ask you to let in and the runs that wait for your review, the
// list for the one picked, and the buttons at the bottom. In projects, a
// field above the list filters the agents, the bar for the agents you
// selected and the inbox notice sit above the buttons, and Escape ends the
// selection.

import { t, useI18n } from "@maxhq/shared/i18n";

import { useEffect } from "react";

import { useServices, useUi } from "@/app/services";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ariaKeys, keyHint, SHORTCUTS } from "@/layout/shortcuts";
import { cn } from "@/lib/utils";
import { openNewAgent } from "@/new-agent/store";
import { CountingQuestion } from "@/counting/question";
import { SkillChanges } from "@/skills/skill-changes";
import { tourMark } from "@/tour/mark";
import { TourOffer } from "@/tour/offer";
import type { SidebarMode } from "@maxhq/shared/ui/store";

import { AddDeviceButton } from "./add-device";
import { Admissions } from "./admissions";
import { DeviceList } from "./devices";
import { FilterField } from "./filter-field";
import { SelectionBar } from "./inbox-menu";
import { InboxNotice } from "./notice";
import { NeedsYou, ProjectList } from "./projects";
import { RunGates } from "./run-gates";
import { SIDEBAR_ID } from "./toggle";
import { UpdateCapsule } from "./update-capsule";

const MODES: { mode: SidebarMode; label: string }[] = [
	{
		mode: "projects",
		get label() {
			return t("Projects");
		},
	},
	{
		mode: "devices",
		get label() {
			return t("Devices");
		},
	},
];

const ModeSwitch = () => {
	const { t } = useI18n();

	const mode = useUi((s) => s.mode);
	const setMode = useUi((s) => s.setMode);
	return (
		<div
			role="group"
			aria-label={t("Show")}
			className="mx-1 mb-2 flex shrink-0 gap-0.5 rounded-[7px] border border-sidebar-border bg-background p-0.5"
		>
			{MODES.map((m) => (
				<button
					key={m.mode}
					type="button"
					aria-pressed={mode === m.mode}
					onClick={() => setMode(m.mode)}
					className={cn(
						"h-6 flex-1 rounded-[5px] text-xs",
						mode === m.mode
							? "bg-border font-[550] text-foreground"
							: "text-muted-foreground hover:text-secondary-foreground"
					)}
				>
					{m.label}
				</button>
			))}
		</div>
	);
};

const Icon = ({ path, size = 13 }: { path: string; size?: number }) => {
	useI18n();
	return (
		<svg
			aria-hidden
			width={size}
			height={size}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth={2}
			strokeLinecap="round"
			strokeLinejoin="round"
			className="shrink-0"
		>
			<path d={path} />
		</svg>
	);
};

const PLUS = "M12 5v14M5 12h14";
const REFRESH = "M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5";

const bordered =
	"mx-1 mt-1.5 flex h-[30px] shrink-0 items-center gap-2 rounded-[7px] border border-track px-2 text-xs text-secondary-foreground disabled:opacity-60 enabled:hover:bg-accent";

const ProjectsFooter = () => {
	const { t } = useI18n();

	const services = useServices();
	const key = keyHint(SHORTCUTS.newAgent);
	return (
		<button
			type="button"
			{...tourMark("new-agent")}
			title={t("New agent {{key}}", { key: key })}
			aria-keyshortcuts={ariaKeys(SHORTCUTS.newAgent)}
			onClick={() => openNewAgent(services)}
			className={bordered}
		>
			<Icon path={PLUS} />
			{t("New agent")}
			<span className="ml-auto text-[11px] text-muted-foreground">{key}</span>
		</button>
	);
};

const DevicesFooter = () => {
	const { t } = useI18n();

	const { source } = useServices();
	return (
		<>
			<UpdateCapsule />
			<AddDeviceButton className={bordered} />
			<button
				type="button"
				onClick={() => void source.refreshLinks(null)}
				className="mx-1 flex h-7 shrink-0 items-center gap-2 rounded-md px-2 text-xs text-muted-foreground hover:text-secondary-foreground"
			>
				<Icon path={REFRESH} size={12} />
				{t("Refresh all")}
			</button>
		</>
	);
};

/** The sidebar. */
export const Sidebar = () => {
	const { t } = useI18n();

	const services = useServices();
	const mode = useUi((s) => s.mode);
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== "Escape" || e.defaultPrevented) return;
			const ui = services.ui.getState();
			if (ui.picked.size > 0) ui.clearPicked();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [services]);
	return (
		<nav
			id={SIDEBAR_ID}
			aria-label={mode === "projects" ? t("Agents") : t("Devices")}
			className="flex w-full min-w-0 flex-col border-r border-sidebar-border bg-sidebar px-1.5 py-2"
		>
			<ModeSwitch />
			{/* What waits for you takes half the column at most, so the list and
			    the buttons under it stay in reach. Past that each part scrolls by
			    itself. Needs you and the skill changes shrink first, down to their
			    first row, so an open run card keeps the most room. */}
			<div className="flex max-h-1/2 shrink-0 flex-col">
				<ScrollArea className="flex flex-col has-[section]:mb-2.5">
					<Admissions />
					<RunGates />
				</ScrollArea>
				{mode === "projects" ? (
					<>
						<NeedsYou />
						<ScrollArea className="flex shrink-99 flex-col has-[section]:mb-2.5 has-[section]:min-h-7">
							<SkillChanges />
						</ScrollArea>
					</>
				) : null}
			</div>
			{mode === "projects" ? <FilterField /> : null}
			{/* It reaches over the column's own padding, where its scrollbar then
			    runs, clear of the rows' dots and buttons. */}
			<ScrollArea className="-mr-1.5 flex-1" viewportClassName="flex flex-col gap-0.5 pr-1.5">
				{mode === "projects" ? <ProjectList /> : <DeviceList />}
			</ScrollArea>
			{mode === "projects" ? (
				<>
					<SelectionBar />
					<InboxNotice />
					<TourOffer />
					<CountingQuestion />
					<ProjectsFooter />
				</>
			) : (
				<DevicesFooter />
			)}
		</nav>
	);
};
