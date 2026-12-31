// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The projects side of the sidebar: the "Needs you" box, the pinned
// agents, then one group per project with its active agents, then the
// shelves. Idle agents over a day old fold into an "older" row, a
// project with PRs a GitHub App reaches gets a Pull requests entry first,
// one with notes gets a Notes entry, and one with workflow runs gets a
// Workflows entry. A project with notes or a live run and no agents shows
// for them. A project you
// hid stays out while its agents are quiet, and the Hidden projects entry
// under the groups lists it. The groups are your projects, and the other
// places an agent ran in fold into one row under them. The filter field
// above narrows all of it.
// The agent rows make one list, which Up and Down move through.

import { useI18n, formatNumber } from "@maxhq/shared/i18n";

import { ChevronRight, ClipboardCheck, Ellipsis, X } from "lucide-react";
import { memo, useMemo, useState } from "react";

import { sameAgents, sameItems, useViewAt, useViewMerged } from "@/app/kept";
import { goToWaiting, openAgent } from "@/app/open-agent";
import { usePromptPrefs } from "@/app/prompt-prefs";
import {
	ACTION_WORDS,
	fallbackLeft,
	leftText,
	markOf,
	pulses,
	waitedText,
} from "@maxhq/shared/actions/actions";
import { useNow } from "@maxhq/shared/lib/clock";
import { formatClock } from "@maxhq/shared/status/format";
import { useServices, useUi, useView } from "@/app/services";
import { keyHint, SHORTCUTS } from "@/layout/shortcuts";
import type { Agent, Timestamp } from "@maxhq/shared/bindings";
import { focusNextRow } from "@/lib/focus";
import { cn } from "@/lib/utils";
import { openNewAgent } from "@/new-agent/store";
import { IconButton } from "@/components/ui/button";
import { Menu, MenuPopup, MenuTrigger } from "@/components/ui/menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { tourMark } from "@/tour/mark";
import { ProjectWorkflows } from "@/workflow/containers";
import { searchWords } from "@maxhq/shared/lib/words";
import { DISMISS_WORDS, dismissStep } from "@maxhq/shared/notices/dismiss";
import { foldKey } from "@maxhq/shared/ui/rows";
import { filterSidebar, type SidebarLists } from "@maxhq/shared/view/filter";
import { notesOf } from "@maxhq/shared/view/notes";
import { projectRuns } from "@maxhq/shared/workflow/select";
import {
	hiddenProjectList,
	type InboxSections,
	inboxSections,
	needsYouList,
	type NeedsYouItem,
	type NeedsYouList,
	type ProjectGroup,
	sidebarGroups,
} from "@maxhq/shared/view/select";

import { AgentRow, Chevron } from "./agent-row";
import { ROW_CLOCK_MS } from "./clock";
import { runSteps } from "./commands";
import { pressAgent } from "./drag";
import { useFilter, useFilterFold } from "./filter";
import { HiddenProjects } from "./hidden-projects";
import { NotesEntry } from "./notes-entry";
import { AddedNote, OtherPlaces, PlaceActions } from "./other-places";
import { usePrefs } from "./prefs";
import { ProjectContextMenu, ProjectMenuItems } from "./project-menu";
import { PullsEntry } from "./pulls-entry";
import { watchRowFocus } from "./row-focus";
import { PinnedList, Shelves } from "./shelves";

// The + and ⋯ at a project header's end, shown on hover and on keyboard focus.
const HEADER_ACTION =
	"hit grid size-5 shrink-0 place-items-center rounded-[5px] text-muted-foreground group-hover/header:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100";

// A project group. It reads the two things it needs from the view on its
// own, so it redraws when its group changes, not on every view change. An
// `other` place offers to add or ignore it in place of what a project does.
const GroupView = ({
	group,
	first,
	other = false,
}: {
	group: ProjectGroup;
	first: boolean;
	other?: boolean;
}) => {
	const { t } = useI18n();

	const stored = useUi((s) => s.collapsed.has(group.key));
	const showingOlder = useUi((s) => s.showingOlder.has(group.key));
	const toggleProject = useUi((s) => s.toggleProject);
	const [open, toggle] = useFilterFold(foldKey("project", group.key), !stored, () =>
		toggleProject(group.key)
	);
	const toggleOlder = useUi((s) => s.toggleOlder);
	const services = useServices();
	const { project } = group;
	// The project holding the agent you're looking at keeps its buttons showing.
	const selected = useUi((s) => s.selectedAgent);
	const holdsSelected = useView((s) => {
		const holder = selected === null ? undefined : s.view.tables.agent.get(selected);
		return (
			project !== undefined &&
			holder !== undefined &&
			s.view.tables.workspace.get(holder.workspace)?.project === project.id
		);
	});
	// A project left without agents says so, unless it shows notes or runs.
	const bare = group.agents.length === 0 && group.older.length === 0;
	const saysNoAgents = useView(
		(s) =>
			bare &&
			(!project ||
				(notesOf(s.view, project.id).length === 0 &&
					projectRuns(s.view, project.id).length === 0))
	);
	const action = cn(HEADER_ACTION, holdsSelected ? "opacity-100" : "opacity-0");

	const header = (
		<div className="group/header flex h-[22px] shrink-0 items-center">
			<button
				type="button"
				aria-expanded={open}
				onClick={toggle}
				className={cn(
					"flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 text-left text-xs font-semibold text-muted-foreground hover:text-secondary-foreground",
					// The room of a project's two buttons, so the device names line up.
					!project && "pr-12"
				)}
			>
				<Chevron closed={!open} />
				<span className="min-w-0 flex-1 truncate text-terminal">{group.name}</span>
				<span className="max-w-1/2 truncate text-[11px] font-normal">
					{group.devices.join(", ")}
				</span>
			</button>
			{project && other ? <PlaceActions project={project} /> : null}
			{project && !other ? (
				<button
					type="button"
					aria-label={t("New agent in {{name}}", { name: group.name })}
					title={t("New agent in {{name}}", { name: group.name })}
					onClick={() => openNewAgent(services, project.id)}
					className={action}
				>
					<svg
						aria-hidden
						width={12}
						height={12}
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						strokeWidth={2.2}
						strokeLinecap="round"
					>
						<path d="M12 5v14M5 12h14" />
					</svg>
				</button>
			) : null}
			{project && !other ? (
				<Menu>
					<MenuTrigger
						aria-label={t("More for {{name}}", { name: group.name })}
						title={t("More")}
						className={cn(
							action,
							"data-popup-open:bg-accent data-popup-open:text-foreground data-popup-open:opacity-100"
						)}
					>
						<Ellipsis aria-hidden size={13} strokeWidth={2.2} />
					</MenuTrigger>
					<MenuPopup align="end" width="sm">
						<ProjectMenuItems project={project} hidden={group.hidden} />
					</MenuPopup>
				</Menu>
			) : null}
		</div>
	);

	return (
		<section aria-label={group.name} className={cn("flex flex-col gap-px", !first && "mt-1.5")}>
			{project ? (
				<ProjectContextMenu project={project} hidden={group.hidden} other={other}>
					{header}
				</ProjectContextMenu>
			) : (
				header
			)}
			{open ? (
				<>
					{project ? <AddedNote project={project} /> : null}
					{project ? <PullsEntry project={project} /> : null}
					{project ? <NotesEntry project={project} /> : null}
					{project ? <ProjectWorkflows project={project} /> : null}
					{group.agents.map((agent) => (
						<AgentRow key={agent.id} agent={agent} />
					))}
					{group.older.length > 0 ? (
						<>
							<button
								type="button"
								aria-expanded={showingOlder}
								onClick={() => toggleOlder(group.key)}
								className="flex h-[22px] shrink-0 items-center gap-1.5 rounded-md pr-2 pl-[22px] text-left text-[11.5px] text-muted-foreground hover:text-secondary-foreground"
							>
								<Chevron closed={!showingOlder} />
								{showingOlder
									? t("Hide {{length}} older", {
											length: formatNumber(group.older.length),
										})
									: t("{{length}} older", {
											length: formatNumber(group.older.length),
										})}
							</button>
							{showingOlder
								? group.older.map((agent) => (
										<AgentRow key={agent.id} agent={agent} />
									))
								: null}
						</>
					) : null}
					{saysNoAgents ? (
						<p className="flex h-[22px] items-center pl-[22px] text-[11.5px] text-muted-foreground">
							{t("No agents")}
						</p>
					) : null}
				</>
			) : null}
		</section>
	);
};

const Group = memo(GroupView);

/** One row of the box: an agent and what it waits on you for. */
const NeedsYouRow = ({
	item,
	now,
	first,
	putOff = false,
}: {
	item: NeedsYouItem;
	now: Timestamp;
	first: boolean;
	/** Set for an action you put off, which says when it comes back. */
	putOff?: boolean;
}) => {
	const { t } = useI18n();
	const services = useServices();
	const pulseMinutes = usePromptPrefs((p) => p.pulseMinutes);
	const action = item.kind === "action";
	const oldest = item.actions[0];
	const left = oldest ? fallbackLeft(oldest, now) : null;
	const until = oldest ? (markOf(oldest)?.clock.later_until ?? null) : null;
	const caller = item.agent.parent
		? services.view.getState().view.tables.agent.get(item.agent.parent)?.title
		: undefined;
	const hover = [
		...item.actions.map((event) => event.summary),
		...(caller ? [t("For {{caller}}", { caller })] : []),
	].join("\n");
	const dismiss = putOff
		? null
		: dismissStep(services.view.getState().view, item.agent, item.through);
	const word = putOff
		? until !== null
			? t("until {{time}}", { time: formatClock(until) })
			: item.ask
		: action
			? left !== null
				? leftText(left)
				: `${item.ask} · ${oldest ? waitedText(oldest, now) : ""}`
			: item.ask;
	const take = (from: HTMLElement) => {
		if (!dismiss) return;
		focusNextRow(from.closest("[data-needs-row]"));
		runSteps(services, [dismiss]);
	};
	const row = (
		<button
			type="button"
			title={hover || undefined}
			onClick={() => {
				openAgent(services, item.agent.id);
				goToWaiting(services, item.agent.id, item.attention?.id ?? null);
			}}
			onKeyDown={(e) => {
				if (dismiss && (e.key === "Delete" || e.key === "Backspace")) take(e.currentTarget);
			}}
			onPointerDown={(e) => pressAgent(services, item.agent, e.nativeEvent)}
			className={cn(
				"flex h-6 w-full items-center gap-2 rounded-md px-1.5 text-left group-hover/needs:bg-prompt-question/12 focus-visible:-outline-offset-2",
				first && "bg-prompt-question/12"
			)}
		>
			{action ? (
				<ClipboardCheck
					aria-hidden
					size={12}
					strokeWidth={2.2}
					className={cn(
						"size-3 shrink-0 rounded-[3px] text-prompt-action [--pulse:var(--prompt-action)]",
						!putOff &&
							oldest &&
							pulses(oldest, now, pulseMinutes) &&
							"animate-needs-you",
						putOff && "opacity-60"
					)}
				/>
			) : (
				<span
					aria-hidden
					className="size-[9px] shrink-0 animate-needs-you rounded-full bg-prompt-question"
				/>
			)}
			<span
				className={cn(
					"min-w-0 flex-1 truncate text-[12.5px]",
					putOff ? "text-muted-foreground" : "text-foreground-strong"
				)}
			>
				{item.agent.title}
			</span>
			<span
				className={cn(
					"shrink-0 text-[11px] tabular-nums",
					// Its place is the Dismiss button's while that shows.
					dismiss && "group-focus-within/needs:invisible group-hover/needs:invisible",
					putOff
						? "text-muted-foreground"
						: action
							? "text-prompt-action-text"
							: "text-prompt-question-text"
				)}
			>
				{word}
			</span>
		</button>
	);
	return (
		<div data-needs-row className="group/needs relative shrink-0">
			{row}
			{dismiss ? (
				<IconButton
					icon={X}
					label={t("Dismiss {{title}}", { title: item.agent.title })}
					title={DISMISS_WORDS.hint}
					onClick={(e) => take(e.currentTarget)}
					className="absolute top-1/2 right-0.5 size-5 -translate-y-1/2 opacity-0 group-focus-within/needs:opacity-100 group-hover/needs:opacity-100 focus-visible:opacity-100"
				/>
			) : null}
		</div>
	);
};

/** How often the box's ages and pulses move on. */
const NEEDS_YOU_CLOCK_MS = 30_000;

const sameItem = (a: NeedsYouItem, b: NeedsYouItem | undefined): boolean =>
	b !== undefined &&
	a.agent === b.agent &&
	a.attention === b.attention &&
	a.ask === b.ask &&
	a.kind === b.kind &&
	a.since === b.since &&
	a.through === b.through &&
	sameItems(a.actions, b.actions);

const sameList = (a: readonly NeedsYouItem[], b: readonly NeedsYouItem[]): boolean =>
	a.length === b.length && a.every((item, i) => sameItem(item, b[i]));

const sameNeedsYou = (a: NeedsYouList, b: NeedsYouList): boolean =>
	sameList(a.now, b.now) && sameList(a.later, b.later);

/**
 * The box listing every agent that waits on you: the questions first, then
 * the actions, each the longest waiting first, and the actions you put off
 * folded under Later at the bottom. Hidden when nothing waits.
 */
export const NeedsYou = () => {
	const { t } = useI18n();

	const now = useNow(NEEDS_YOU_CLOCK_MS);
	const [openLater, setOpenLater] = useState(false);
	const { now: items, later } = useViewAt(NEEDS_YOU_CLOCK_MS, needsYouList, sameNeedsYou, []);
	if (items.length === 0 && later.length === 0) return null;
	return (
		<section
			{...tourMark("needs-you")}
			aria-label={t("{{countText}} agents need you", {
				count: items.length,
				countText: formatNumber(items.length),
			})}
			className={cn(
				"mx-1 mb-2.5 flex shrink-99 flex-col rounded-lg border border-prompt-question/22 bg-prompt-question/7 p-1.5",
				// The heading and the first row, and half of the next to say there are more.
				items.length + later.length > 1 ? "min-h-[70px]" : "min-h-[58px]"
			)}
		>
			<div
				title={t("Next agent waiting on you {{value1}}", {
					value1: keyHint(SHORTCUTS.nextWaiting),
				})}
				className="flex shrink-0 items-center justify-between pr-1 pb-1 pl-[11px] text-xs font-semibold text-prompt-question-text"
			>
				<span>{t("Needs you")}</span>
				{items.length > 0 ? (
					<span className="tabular-nums">{formatNumber(items.length)}</span>
				) : null}
			</div>
			<ScrollArea className="flex flex-col" viewportClassName="flex flex-col">
				{items.map((item, i) => (
					<NeedsYouRow
						key={`${item.kind}-${item.agent.id}`}
						item={item}
						now={now}
						first={i === 0}
					/>
				))}
				{later.length > 0 ? (
					<>
						<button
							type="button"
							aria-expanded={openLater}
							onClick={() => setOpenLater(!openLater)}
							className="flex h-6 shrink-0 items-center gap-2 rounded-md px-1.5 text-left text-[11.5px] text-muted-foreground hover:bg-prompt-question/12 focus-visible:-outline-offset-2"
						>
							<ChevronRight
								aria-hidden
								size={12}
								strokeWidth={2.2}
								className={cn(
									"shrink-0 transition-transform",
									openLater && "rotate-90"
								)}
							/>
							<span className="min-w-0 flex-1 truncate">{ACTION_WORDS.later}</span>
							<span className="shrink-0 tabular-nums">
								{formatNumber(later.length)}
							</span>
						</button>
						{openLater
							? later.map((item) => (
									<NeedsYouRow
										key={item.agent.id}
										item={item}
										now={now}
										first={false}
										putOff
									/>
								))
							: null}
					</>
				) : null}
			</ScrollArea>
		</section>
	);
};

const sameGroup = (a: ProjectGroup, b: ProjectGroup): boolean =>
	a.key === b.key &&
	a.project === b.project &&
	a.hidden === b.hidden &&
	a.name === b.name &&
	sameItems(a.devices, b.devices) &&
	sameAgents(a.agents, b.agents) &&
	sameAgents(a.older, b.older);

const keepItems = <T,>(last: readonly T[], next: readonly T[]): readonly T[] =>
	sameItems(last, next) ? last : next;

const keepAgents = (last: readonly Agent[], next: readonly Agent[]): readonly Agent[] =>
	sameAgents(last, next) ? last : next;

const keepGroups = (
	last: readonly ProjectGroup[],
	next: readonly ProjectGroup[]
): readonly ProjectGroup[] => {
	const held = new Map(last.map((group) => [group.key, group]));
	const kept = next.map((group) => {
		const before = held.get(group.key);
		return before && sameGroup(before, group) ? before : group;
	});
	return keepItems(last, kept);
};

const keepSections = (last: InboxSections, next: InboxSections): InboxSections => {
	const kept = {
		pinned: keepAgents(last.pinned, next.pinned),
		working: keepAgents(last.working, next.working),
		snoozed: keepAgents(last.snoozed, next.snoozed),
		settled: keepAgents(last.settled, next.settled),
	};
	return kept.pinned === last.pinned &&
		kept.working === last.working &&
		kept.snoozed === last.snoozed &&
		kept.settled === last.settled
		? last
		: kept;
};

/**
 * The new lists, keeping each group, shelf and the hidden projects from the
 * last ones where they didn't change, and the last lists whole when nothing
 * did. A group or shelf that stays the same object doesn't redraw.
 */
const keepLists = (last: SidebarLists, next: SidebarLists): SidebarLists => {
	const groups = keepGroups(last.groups, next.groups);
	const others = keepGroups(last.others, next.others);
	const sections = keepSections(last.sections, next.sections);
	const hidden = keepItems(last.hidden, next.hidden);
	return groups === last.groups &&
		others === last.others &&
		sections === last.sections &&
		hidden === last.hidden
		? last
		: { groups, others, sections, hidden };
};

/**
 * The pinned agents, every project with its active agents, the hidden
 * projects, and the shelves. Which group, fold or shelf an agent sits in
 * moves with the view and the time, so the list works it out on each view
 * change and each tick of the sidebar's clock, and keeps every part that
 * stayed the same. A busy agent's change then redraws its own group, and a
 * tick that moves nothing redraws nothing.
 */
export const ProjectList = () => {
	const { t } = useI18n();

	const workingShelf = usePrefs((p) => p.workingShelf);
	const query = useFilter();
	const words = useMemo(() => searchWords(query), [query]);
	const filtering = words.length > 0;
	const lists = useViewMerged(
		ROW_CLOCK_MS,
		(view, now) =>
			filterSidebar(
				view,
				now,
				{
					...sidebarGroups(view, now, { workingShelf }),
					sections: inboxSections(view, now, { workingShelf }),
					hidden: hiddenProjectList(view),
				},
				words
			),
		keepLists,
		[workingShelf, words]
	);
	const { pinned, working, snoozed, settled } = lists.sections;
	const shown = lists.groups.length + pinned.length + working.length + snoozed.length;
	const folded = settled.length + lists.others.length + lists.hidden.length;
	if (shown + folded === 0) {
		return (
			<p className="px-2 py-1 text-xs text-muted-foreground">
				{filtering
					? t("No agents match")
					: t("No agents yet. Those you start show up here, also from a terminal.")}
			</p>
		);
	}
	return (
		<div
			ref={rowFocus}
			role="listbox"
			aria-label={t("Agents")}
			aria-multiselectable
			className="flex shrink-0 grow flex-col gap-px"
		>
			<PinnedList agents={pinned} />
			{lists.groups.map((group, i) => (
				<Group key={group.key} group={group} first={i === 0} />
			))}
			{lists.groups.length === 0 && !filtering ? (
				<p className="px-2 py-1 text-xs text-muted-foreground">{t("No active agents")}</p>
			) : null}
			<OtherPlaces groups={lists.others}>
				{(group) => <Group key={group.key} group={group} first={false} other />}
			</OtherPlaces>
			<HiddenProjects projects={lists.hidden} />
			<Shelves sections={lists.sections} />
		</div>
	);
};

// The agent rows take one Tab stop, and Up and Down move between them.
const rowFocus = (root: HTMLDivElement | null) => (root ? watchRowFocus(root) : undefined);
