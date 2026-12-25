// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A project's Pulls page: the open and closed PRs on two tabs, in columns
// that line up, sorted by merge readiness unless you pick another sort. Each row opens its PR in the viewer
// beside the page, and each agent linked to it opens that agent. A project
// on GitLab has merge requests, and the page says so in GitLab's words.

import { useI18n, formatNumber } from "@maxhq/shared/i18n";

import { ArrowLeft, ArrowUpDown } from "lucide-react";
import { useMemo, useState } from "react";

import { Button, CHIP_LOOK } from "@/components/ui/button";
import { openAgent } from "@/app/open-agent";
import { useServices, useSteadyView, useUi, useView } from "@/app/services";
import { CutText } from "@/components/ui/cut-text";
import {
	Menu,
	MenuItem,
	MenuPopup,
	MenuRadioGroup,
	MenuRadioItem,
	MenuTrigger,
} from "@/components/ui/menu";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import type { ProjectId, PullListState, PullSummary } from "@maxhq/shared/bindings";
import { projectForge } from "@maxhq/shared/forge/sign-ins";
import { forgeTerms } from "@maxhq/shared/forge/terms";
import { useNow } from "@maxhq/shared/lib/clock";
import { pullDevice, pullsDevice } from "@maxhq/shared/pulls/devices";
import { agentsWithPull, samePull } from "@maxhq/shared/pulls/links";
import { type PullSort, SORT_OPTIONS, sortPulls } from "@maxhq/shared/pulls/list";
import { formatAgoShort, plural } from "@maxhq/shared/status/format";
import { shownPullOf } from "@maxhq/shared/ui/store";

import { ChecksMark, PullSize, PullStateBadge, ReviewMark, UnknownChecksBanner } from "./look";
import { usePulls } from "./queries";

const Line = ({ children, error }: { children: string; error?: boolean }) => {
	useI18n();
	return (
		<p
			role={error ? "alert" : undefined}
			className={cn(
				"px-1 py-8 text-center text-[12.5px]",
				error ? "text-status-error-text" : "text-muted-foreground"
			)}
		>
			{children}
		</p>
	);
};

// Each row lays its cells on the list's own columns, so checks, reviews and
// sizes line up whatever a title or an agent's name takes. A narrow list
// leaves the sizes out and puts the agents under the title.
const COLUMNS =
	"grid grid-cols-[auto_minmax(0,1fr)_repeat(6,auto)] @max-[36rem]:grid-cols-[auto_minmax(0,1fr)_repeat(4,auto)]";

const PullRow = ({ row, project }: { row: PullSummary; project: ProjectId }) => {
	const { t } = useI18n();

	const services = useServices();
	const view = useSteadyView();
	const now = useNow(60_000);
	const openPull = useUi((s) => s.openPull);
	const shown = useUi(shownPullOf);
	const [agent, ...others] = useMemo(() => agentsWithPull(view, row.key), [view, row.key]);
	const device = pullDevice(view, row, project, now);
	const { pull } = row;
	return (
		<li className="col-span-full grid grid-cols-subgrid items-center border-t border-sidebar-border first:border-transparent">
			<button
				type="button"
				disabled={!device}
				onClick={() => device && openPull({ key: row.key, device })}
				aria-current={shown && samePull(shown.key, row.key) ? "true" : undefined}
				className="col-[1/-2] grid grid-cols-subgrid items-center rounded-md py-2 text-left @max-[36rem]:col-[1/-1] hover:bg-secondary aria-current:bg-selected"
			>
				<span className="pl-2 text-right font-mono text-xs text-muted-foreground tabular-nums">
					{row.key.forge === "gitlab" ? "!" : "#"}
					{formatNumber(row.key.number, { useGrouping: false })}
				</span>
				<span className="flex min-w-0 flex-col gap-0.5 pl-2.5">
					<CutText text={pull.title} className="text-[13px] text-foreground-strong" />
					<span className="truncate text-[11.5px] text-muted-foreground">
						{pull.author}
					</span>
				</span>
				{/* A closed one says whether it was merged. Open is what the tab says. */}
				<span className="pl-3">
					{pull.draft || pull.state !== "open" ? <PullStateBadge pull={pull} /> : null}
				</span>
				<span className="flex pl-3">
					<ChecksMark state={pull.checks} />
				</span>
				<span className="flex pl-2">
					<ReviewMark state={pull.review} />
				</span>
				<span className="pl-3 text-right @max-[36rem]:hidden">
					<PullSize pull={pull} />
				</span>
				<span
					title={t("Last changed")}
					className="pl-3 pr-2 text-right text-[11px] text-muted-foreground tabular-nums"
				>
					{formatAgoShort(pull.updated_at, now)}
				</span>
			</button>
			{/* One agent and how many more, so every row is as high as the next. */}
			<span className="flex max-w-[240px] items-center gap-1 pl-2 @max-[52rem]:max-w-[150px] @max-[36rem]:col-[2/-1] @max-[36rem]:max-w-none @max-[36rem]:pb-2 @max-[36rem]:empty:hidden">
				{agent ? (
					<button
						type="button"
						onClick={() => openAgent(services, agent.id)}
						className={cn(CHIP_LOOK, "min-w-0 shrink px-[5px]")}
					>
						<CutText text={agent.title} />
					</button>
				) : null}
				{others.length > 0 ? (
					<Menu>
						<MenuTrigger
							aria-label={plural(others.length, "agent")}
							className={cn(CHIP_LOOK, "px-[5px] tabular-nums")}
						>
							+{formatNumber(others.length)}
						</MenuTrigger>
						<MenuPopup align="end">
							{others.map((other) => (
								<MenuItem
									key={other.id}
									label={other.title}
									onClick={() => openAgent(services, other.id)}
								/>
							))}
						</MenuPopup>
					</Menu>
				) : null}
			</span>
		</li>
	);
};

const PullList = ({
	project,
	state,
	sort,
}: {
	project: ProjectId;
	state: PullListState;
	sort: PullSort;
}) => {
	const { t } = useI18n();

	const list = usePulls(project, state);
	const view = useSteadyView();
	const now = useNow(60_000);
	const record = view.tables.project.get(project);
	const gitlab = record ? projectForge(view, record) === "gitlab" : false;
	const rows = useMemo(() => (list.data ? sortPulls(list.data, sort) : []), [list.data, sort]);
	const message = list.error?.message;
	const failure =
		message === undefined
			? null
			: gitlab
				? t("Couldn't read the merge requests. {{message}}", { message })
				: t("Couldn't read the pull requests. {{message}}", { message });
	if (failure !== null && rows.length === 0) return <Line error>{failure}</Line>;
	if (!list.data)
		return (
			<Line>{gitlab ? t("Reading the merge requests") : t("Reading the pull requests")}</Line>
		);
	if (rows.length === 0)
		return (
			<Line>
				{state === "open"
					? gitlab
						? t("No open merge requests")
						: t("No open pull requests")
					: gitlab
						? t("No closed merge requests")
						: t("No closed pull requests")}
			</Line>
		);
	// Only GitHub's App leaves checks unread for want of a permission.
	const unknown = rows.find(
		(row) => row.pull.checks === "unknown" && (row.key.forge ?? "github") === "github"
	);
	const listed = { value1: state === "open" ? t("Open", { context: "state" }) : t("Closed") };
	return (
		// In a wider window a row's marks would be too far from its title to follow.
		<div className="@container flex max-w-[1100px] flex-col gap-3">
			{failure === null ? null : (
				<p role="alert" className="px-1 text-[12.5px] text-status-error-text">
					{failure}
				</p>
			)}
			{unknown ? (
				<UnknownChecksBanner
					repo={unknown.key.repo}
					device={pullsDevice(view, project, now)}
				/>
			) : null}
			<ul
				aria-label={
					gitlab
						? t("{{value1}} merge requests", listed)
						: t("{{value1}} pull requests", listed)
				}
				className={COLUMNS}
			>
				{rows.map((row) => (
					<PullRow
						key={`${row.key.repo}#${row.key.number}`}
						row={row}
						project={project}
					/>
				))}
			</ul>
		</div>
	);
};

const SortMenu = ({ sort, onSort }: { sort: PullSort; onSort: (sort: PullSort) => void }) => {
	const { t } = useI18n();

	const label = SORT_OPTIONS.find((option) => option.value === sort)?.label ?? "";
	return (
		<Menu>
			<MenuTrigger
				render={
					<Button aria-label={t("Sort: {{label}}", { label: label })}>
						<ArrowUpDown aria-hidden size={13} />
						{label}
					</Button>
				}
			/>
			<MenuPopup align="end" width="sm">
				<MenuRadioGroup value={sort} onValueChange={(value: PullSort) => onSort(value)}>
					{SORT_OPTIONS.map((option) => (
						<MenuRadioItem
							key={option.value}
							value={option.value}
							label={option.label}
						/>
					))}
				</MenuRadioGroup>
			</MenuPopup>
		</Menu>
	);
};

/** A project's Pulls page. */
export const PullsPage = ({ project }: { project: ProjectId }) => {
	const { t } = useI18n();

	const name = useView((s) => s.view.tables.project.get(project)?.name ?? t("Project"));
	const forge = useView((s) => {
		const record = s.view.tables.project.get(project);
		return record ? projectForge(s.view, record) : null;
	});
	const closePulls = useUi((s) => s.closePulls);
	const [sort, setSort] = useState<PullSort>("ready");
	return (
		<Tabs defaultValue="open" className="flex h-full flex-col">
			<header className="flex flex-col gap-3 border-b border-sidebar-border px-5 pt-4 pb-3">
				<div className="flex items-center gap-3">
					<Button onClick={closePulls} title={t("Back to the agents")}>
						<ArrowLeft aria-hidden size={13} />
						{t("Back")}
					</Button>
					<div className="min-w-0 flex-1">
						<p className="truncate text-[11.5px] text-muted-foreground">{name}</p>
						<h1 className="text-[15px] font-[650] text-foreground-strong">
							{forgeTerms(forge).list}
						</h1>
					</div>
				</div>
				{/* As wide as the list, whose rows reach 4px past the header at each side. */}
				<div className="flex max-w-[1092px] items-center justify-between gap-2">
					<TabsList>
						<TabsTab value="open">{t("Open", { context: "state" })}</TabsTab>
						<TabsTab value="closed">{t("Closed")}</TabsTab>
					</TabsList>
					<SortMenu sort={sort} onSort={setSort} />
				</div>
			</header>
			<div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
				<TabsPanel value="open">
					<PullList project={project} state="open" sort={sort} />
				</TabsPanel>
				<TabsPanel value="closed">
					<PullList project={project} state="closed" sort={sort} />
				</TabsPanel>
			</div>
		</Tabs>
	);
};
