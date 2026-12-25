// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The PR viewer, a panel on the right of the main area, laid out as a
// detail panel: the PR's number, title, state, author and branches, a link to
// it on its forge, four tabs, and the bar you review it from. Its left edge
// drags it wider. The close button and Escape close it. Where the main area
// has no room for both, the panel lies over it, unless an agent there waits
// for you. A GitLab merge request reads in GitLab's words: "!12" and Open on
// GitLab.

import { useI18n, formatNumber } from "@maxhq/shared/i18n";

import { Tabs } from "@base-ui/react/tabs";
import { X } from "lucide-react";
import { type CSSProperties, useCallback, useEffect, useRef, useState } from "react";
import { useStore } from "zustand";

import { focusActivePane } from "@/agent-view/pane-focus";
import { useServices, useUi, useView } from "@/app/services";
import { ResizeEdge } from "@/components/resize-edge";
import { CutText } from "@/components/ui/cut-text";
import { useFocusHandOff } from "@/lib/focus";
import { cn } from "@/lib/utils";
import { waitsInPane } from "@maxhq/shared/agent-access/away-ask";
import { type ShownPull, shownPullOf } from "@maxhq/shared/ui/store";
import { pullPage } from "@maxhq/shared/forge/forges";
import { termsFor } from "@maxhq/shared/forge/terms";
import { notesKey } from "@maxhq/shared/pulls/written";

import { PullConversationTab } from "./conversation";
import { PullStateBadge, OutLink } from "./look";
import { useMergeWaitReads, usePull } from "./queries";
import { ReviewBar } from "./review-bar";
import { PullSummaryTab } from "./summary";
import { PullChecksTab, PullFilesTab } from "./tabs";
import { DEFAULT_WIDTH, keepWidth, MIN_WIDTH, pullWidth, ROOM_BESIDE, showWidth } from "./width";

const TAB =
	"h-[26px] min-w-0 truncate rounded-[6px] px-2 text-[12px] text-secondary-foreground hover:bg-secondary data-active:bg-selected data-active:text-foreground";

// Under twice their least width there's no room for the panel and the main
// area both, so it lies over that.
const OVER =
	"@max-[680px]/main:absolute @max-[680px]/main:inset-y-0 @max-[680px]/main:right-0 @max-[680px]/main:z-20 @max-[680px]/main:w-[min(520px,calc(100%-40px))] @max-[680px]/main:shadow-popup";
// But an agent there that waits for you keeps its answers in sight, so the
// panel stays beside it and leaves it the room they need.
const BESIDE_WAITING =
	"min-w-[340px] @max-[680px]/main:w-[max(300px,calc(100%-330px))] @max-[680px]/main:min-w-0";

type PullTab = "summary" | "files" | "checks" | "conversation";

/** The PR `shown` names, beside the main area. */
export const PullViewer = ({ shown }: { shown: ShownPull }) => {
	const { t } = useI18n();

	const services = useServices();
	const { key, device } = shown;
	const pr = usePull(device, key);
	useMergeWaitReads(key);
	const pull = pr.data?.summary.pull;
	const terms = termsFor(key);
	const gitlab = key.forge === "gitlab";
	const number = formatNumber(key.number, { useGrouping: false });
	// Whether the agent it's open beside waits for you. The list of PRs has none.
	const beside = useUi((s) => (s.pullsOf === null ? s.selectedAgent : null));
	const waits = useView((s) => {
		const agent = beside === null ? undefined : s.view.tables.agent.get(beside);
		return agent !== undefined && waitsInPane(s.view, agent);
	});
	const [tab, setTab] = useState<PullTab>("summary");
	const [panel, setPanel] = useState<HTMLElement | null>(null);
	const width = useStore(pullWidth, (s) => s.width);
	// The panel shares its row with the main area.
	const room = () => panel?.parentElement?.clientWidth || window.innerWidth;

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== "Escape" || e.defaultPrevented) return;
			services.ui.getState().closePull();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [services]);

	// What opened it takes the focus back as it closes, or the pane beside it.
	const part = useRef<HTMLElement>(null);
	const hold = useCallback((element: HTMLElement | null) => {
		part.current = element;
		setPanel(element);
	}, []);
	const [from] = useState(() => document.activeElement);
	useFocusHandOff(part, () => {
		const ui = services.ui.getState();
		if (shownPullOf(ui) !== null) return;
		if (from instanceof HTMLElement && from !== document.body && from.isConnected) from.focus();
		else if (ui.pullsOf === null) focusActivePane(services);
	});

	return (
		<aside
			ref={hold}
			aria-label={
				gitlab
					? t("Merge request !{{number}}", { number })
					: t("Pull request #{{number}}", { number })
			}
			style={
				{
					"--beside":
						width === null
							? `min(${DEFAULT_WIDTH}px, 46%)`
							: `min(${width}px, calc(100% - ${ROOM_BESIDE}px))`,
					minWidth: waits ? undefined : MIN_WIDTH,
				} as CSSProperties
			}
			className={cn(
				"relative flex w-(--beside) shrink-0 animate-slide-in flex-col border-l border-sidebar-border bg-subpanel",
				waits ? BESIDE_WAITING : OVER
			)}
		>
			<ResizeEdge
				label={gitlab ? t("Resize the merge request") : t("Resize the pull request")}
				side="left"
				width={width ?? (panel?.offsetWidth || DEFAULT_WIDTH)}
				min={MIN_WIDTH}
				max={Math.max(MIN_WIDTH, room() - ROOM_BESIDE)}
				onDrag={(next) => showWidth(next, room())}
				onDone={(next) => {
					if (next !== undefined) showWidth(next, room());
					keepWidth();
				}}
				onReset={() => {
					pullWidth.setState({ width: null });
					keepWidth();
				}}
			/>
			<header className="flex flex-col gap-1.5 border-b border-sidebar-border px-4 pt-3 pb-2.5">
				<div className="flex items-start gap-2">
					<h2 className="min-w-0 flex-1 text-[14px] font-[650] text-foreground-strong">
						<span className="mr-1.5 font-mono font-normal text-muted-foreground">
							{gitlab ? `!${number}` : `#${number}`}
						</span>
						{pull?.title ?? ""}
					</h2>
					<button
						type="button"
						aria-label={
							gitlab ? t("Close the merge request") : t("Close the pull request")
						}
						onClick={() => services.ui.getState().closePull()}
						className="grid size-[22px] shrink-0 place-items-center rounded-[5px] text-muted-foreground hover:bg-accent hover:text-foreground"
					>
						<X aria-hidden size={13} strokeWidth={2.4} />
					</button>
				</div>
				<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-muted-foreground">
					{pull ? (
						<>
							<PullStateBadge pull={pull} />
							<span>{pull.author}</span>
							<CutText
								text={t("{{head}} into {{base}}", {
									head: pull.head,
									base: pull.base,
								})}
								className="font-mono"
							/>
						</>
					) : null}
					{/* The files have a page of their own there. */}
					<OutLink
						href={pullPage(key, pull, tab === "files" ? "files" : undefined)}
						className="ml-auto"
					>
						{terms.open}
					</OutLink>
				</div>
			</header>
			<Tabs.Root
				value={tab}
				onValueChange={(next: PullTab) => setTab(next)}
				className="flex min-h-0 flex-1 flex-col"
			>
				<Tabs.List className="flex gap-1 border-b border-sidebar-border px-3 py-1.5">
					<Tabs.Tab value="summary" className={TAB}>
						{t("Summary")}
					</Tabs.Tab>
					<Tabs.Tab value="files" className={TAB}>
						{t("Files")}
					</Tabs.Tab>
					<Tabs.Tab value="checks" className={TAB}>
						{t("Checks")}
					</Tabs.Tab>
					<Tabs.Tab value="conversation" className={TAB}>
						{t("Conversation")}
					</Tabs.Tab>
				</Tabs.List>
				<div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
					<Tabs.Panel value="summary">
						{/* What was read before stays under it, with what you picked there. */}
						{pr.error ? (
							<p role="alert" className="pb-3 text-[12.5px] text-status-error-text">
								{gitlab
									? t("Couldn't read the merge request. {{message}}", {
											message: pr.error.message,
										})
									: t("Couldn't read the pull request. {{message}}", {
											message: pr.error.message,
										})}
							</p>
						) : null}
						{pr.data ? (
							<PullSummaryTab
								key={`${key.host ?? ""}/${key.repo}#${key.number}`}
								pr={pr.data}
								onChecks={() => setTab("checks")}
							/>
						) : pr.error ? null : (
							<p className="text-[12.5px] text-muted-foreground">
								{gitlab
									? t("Reading the merge request")
									: t("Reading the pull request")}
							</p>
						)}
					</Tabs.Panel>
					<Tabs.Panel value="files">
						<PullFilesTab shown={shown} />
					</Tabs.Panel>
					<Tabs.Panel value="checks">
						<PullChecksTab shown={shown} />
					</Tabs.Panel>
					<Tabs.Panel value="conversation">
						<PullConversationTab shown={shown} />
					</Tabs.Panel>
				</div>
				{pr.data ? <ReviewBar key={notesKey(key)} pr={pr.data} /> : null}
			</Tabs.Root>
		</aside>
	);
};
