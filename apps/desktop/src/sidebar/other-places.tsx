// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The places an agent ran in that aren't a project of yours: a scratch
// folder, a test's fixture, a repository you opened once in a terminal.
// They gather in one closed row under your projects. Opened, each place
// shows its agents like a project does, with a way to add it to yours or to
// ignore it. An agent there that needs you is in Needs you as any other.

import { useI18n, formatNumber } from "@maxhq/shared/i18n";

import { EyeOff, FolderOpen, FolderPlus } from "lucide-react";
import type { ReactNode } from "react";

import { useViewAt } from "@/app/kept";
import { type Services, useServices, useUi } from "@/app/services";
import { IconButton } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { openSettings } from "@/settings/store";
import type { Project } from "@maxhq/shared/bindings";
import { addedLine, setProjectOwn } from "@maxhq/shared/ui/hide-project";
import { OTHER_PLACES } from "@maxhq/shared/ui/rows";
import { type ProjectGroup, workingIn } from "@maxhq/shared/view/select";

import { Chevron } from "./agent-row";
import { ROW_CLOCK_MS } from "./clock";
import { useFilterFold } from "./filter";
import { setHidden } from "./hidden-projects";
import { noticesOf } from "./notices";
import { setPrefs, usePrefs } from "./prefs";

const SMALL =
	"shrink-0 rounded-[5px] px-1.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground";

/** Makes the project yours, or takes it out, saying what went wrong. */
export const setOwn = (services: Services, project: Project, own: boolean) =>
	setProjectOwn(noticesOf(services), project, own);

/**
 * A place's two buttons, in the header of its group. They're as wide as a
 * project's + and ⋯, so the device names of both end at the same spot, which
 * words would move in every language.
 */
export const PlaceActions = ({ project }: { project: Project }) => {
	const { t } = useI18n();
	const services = useServices();
	const { name } = project;
	return (
		<>
			<IconButton
				icon={FolderPlus}
				label={t("Add {{name}} to your projects", { name })}
				onClick={() => void setOwn(services, project, true)}
				className="hit size-5"
			/>
			<IconButton
				icon={EyeOff}
				label={t("Ignore {{name}}", { name })}
				onClick={() => void setHidden(services, project, true)}
				className="hit size-5"
			/>
		</>
	);
};

/** Says that an agent added the project for you, for a while, with a way to take it out. */
export const AddedNote = ({ project }: { project: Project }) => {
	const { t } = useI18n();
	const services = useServices();
	const line = useViewAt(
		ROW_CLOCK_MS,
		(view, now) => addedLine(view, project.id, now),
		Object.is,
		[project.id]
	);
	if (line === null) return null;
	const { name } = project;
	return (
		<div className="flex h-[22px] shrink-0 items-center gap-1 pr-1 pl-[22px] text-[11.5px] text-muted-foreground">
			<span className="min-w-0 flex-1 truncate" title={line}>
				{line}
			</span>
			<button
				type="button"
				aria-label={t("Keep {{name}}", { name })}
				onClick={() => void setOwn(services, project, true)}
				className={SMALL}
			>
				{t("Keep")}
			</button>
			<button
				type="button"
				aria-label={t("Take {{name}} out of the sidebar", { name })}
				onClick={() => void setOwn(services, project, false)}
				className={SMALL}
			>
				{t("Remove")}
			</button>
		</div>
	);
};

/** What Other places is, until you've read it once. */
const Explained = () => {
	const { t } = useI18n();
	const services = useServices();
	const read = usePrefs((p) => p.otherPlacesRead);
	if (read) return null;
	return (
		<div className="mx-1 mt-0.5 mb-1 flex flex-col gap-1.5 rounded-lg border border-sidebar-border bg-subpanel p-2 text-[11.5px] text-secondary-foreground">
			<p>
				{t(
					"Your projects are the ones you added or started an agent in. The other places agents ran in are here, to add or ignore. An agent that needs you still shows on top."
				)}
			</p>
			<div className="flex justify-end gap-1">
				<button
					type="button"
					onClick={() => openSettings(services, { kind: "page", at: "projects" })}
					className={SMALL}
				>
					{t("Settings")}
				</button>
				<button
					type="button"
					onClick={() => setPrefs(services, { otherPlacesRead: true })}
					className={cn(SMALL, "text-foreground")}
				>
					{t("Got it")}
				</button>
			</div>
		</div>
	);
};

/**
 * The Other places row, closed at first, with the groups `children` draws
 * while it's open. Absent while there are none.
 */
export const OtherPlaces = ({
	groups,
	children,
}: {
	groups: readonly ProjectGroup[];
	children: (group: ProjectGroup) => ReactNode;
}) => {
	const { t } = useI18n();
	const stored = useUi((s) => s.collapsed.has(OTHER_PLACES));
	const toggleProject = useUi((s) => s.toggleProject);
	const [open, toggle] = useFilterFold(OTHER_PLACES, stored, () => toggleProject(OTHER_PLACES));
	if (groups.length === 0) return null;
	const working = workingIn(groups);
	return (
		<section aria-label={t("Other places")} className="mt-1.5 flex flex-col gap-px">
			<button
				type="button"
				aria-expanded={open}
				onClick={toggle}
				className="flex h-[22px] shrink-0 items-center gap-1.5 rounded-md px-2 text-left text-xs font-semibold text-muted-foreground hover:text-secondary-foreground"
			>
				<Chevron closed={!open} />
				<FolderOpen aria-hidden size={11} strokeWidth={2.2} className="shrink-0" />
				<span className="min-w-0 flex-1 truncate">{t("Other places")}</span>
				{working > 0 ? (
					<span className="shrink-0 text-[11px] font-normal">
						{t("{{count}} active", { count: working })}
					</span>
				) : null}
				<span className="shrink-0 text-[11px] font-normal tabular-nums">
					{formatNumber(groups.length)}
				</span>
			</button>
			<Explained />
			{open ? <div className="flex flex-col gap-px pl-2">{groups.map(children)}</div> : null}
		</section>
	);
};
