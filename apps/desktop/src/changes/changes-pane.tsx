// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Changes pane: what an agent's git checkout holds that isn't
// committed, or what its branch adds to the branch it left. The top says
// which branch, what it's compared with and how much changed. Below are the
// files with their diffs, where you pick lines to comment on, and the
// comments waiting to go in a message. It reads while you can see it: when
// it shows, when the window comes back, when the agent's turn ends, when a
// file change lands in its timeline and when you ask.

import { Menu } from "@base-ui/react/menu";
import { Check, ChevronDown, GitBranch, List, RefreshCw } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useStore } from "zustand";

import { useTimeline } from "@/agent-view/use-timeline";
import { useServices, useView } from "@/app/services";
import { ConsentCard } from "@/components/consent-card";
import { Popover, PopoverPopup, PopoverTrigger } from "@/components/ui/popover";
import { MENU_ITEM, MENU_POPUP } from "@/composer";
import { cn } from "@/lib/utils";
import { Empty } from "@/main-area/empty";
import { PullSize } from "@/pulls/look";
import { SECONDARY, SEG, SEG_ITEM } from "@/settings/controls";
import type { AgentId, Changes } from "@maxhq/shared/bindings";
import { type CommentDraft, type LineComment, sitsIn } from "@maxhq/shared/changes/comments";
import { watchFileChanges } from "@maxhq/shared/changes/follow";
import { comparedWith, filesText, nothingChanged, standing } from "@maxhq/shared/changes/look";
import { leftOf } from "@maxhq/shared/changes/git-work";
import { type ChangesReader, sameOf } from "@maxhq/shared/changes/reader";
import { t, useI18n } from "@maxhq/shared/i18n";
import { deviceName } from "@maxhq/shared/view/select";

import { type GitPanel, GitButtons, GitPanelFor, GitRunStatus } from "./commit";
import { CommentBox, CommentNote, CommentsBar } from "./comments";
import { FileList, type FileListHandle, JumpList } from "./file-list";
import { gitWorkIn, useGitRun, useGitRunner } from "./git-work";
import { commentsIn, useAgentChanges, useReadsOnTurns } from "./state";

// From this many files on there's a list to jump between them, since this
// many diffs never fit a screen. It sits at the side from this width, and
// opens from a button in a narrower pane.
const JUMP_FROM = 8;
const SIDE_FROM_PX = 720;

/** Reads again while the pane shows and the agent works. */
const Follow = ({ agent, reader }: { agent: AgentId; reader: ChangesReader }) => {
	const timeline = useTimeline(agent);
	useEffect(() => watchFileChanges(timeline.store, reader.changed), [timeline, reader]);
	useEffect(() => {
		window.addEventListener("focus", reader.changed);
		return () => window.removeEventListener("focus", reader.changed);
	}, [reader]);
	return null;
};

/** A line in the middle of the pane, with a button that reads again. */
const Notice = ({ children, onRetry }: { children: string; onRetry: () => void }) => {
	const { t } = useI18n();
	return (
		<div className="grid h-full place-items-center px-8">
			<div className="flex max-w-[48ch] flex-col items-center gap-3 text-center">
				<p className="text-[13px] text-muted-foreground">{children}</p>
				<button type="button" className={SECONDARY} onClick={onRetry}>
					{t("Try again")}
				</button>
			</div>
		</div>
	);
};

/** The repository's settings that name programs, for you to agree to. */
const TrustCard = ({
	settings,
	where,
	onAgree,
}: {
	settings: readonly string[];
	where: string;
	onAgree: () => void;
}) => {
	const { t } = useI18n();
	return (
		<div className="h-full overflow-y-auto px-4 py-6">
			<div className="mx-auto max-w-[640px]">
				<ConsentCard
					title={t("Showing the changes can run programs")}
					risk={t(
						"This repository's own git settings name programs or places that git uses to show changes. They would run on {{device}} as you, outside the agent's sandbox, and an agent can write these settings. Go on only if you know them.",
						{ device: where }
					)}
					details={[]}
					answers={[{ label: t("Show the changes"), onAnswer: onAgree }]}
					remember={t("Asks again when one of these settings changes.")}
				>
					<ul
						aria-label={t("Git settings")}
						className="flex flex-col gap-1 rounded-[8px] border border-track bg-subpanel px-3 py-2.5 font-mono text-[11.5px] text-foreground select-text"
					>
						{settings.map((setting) => (
							<li key={setting} className="break-all">
								{setting}
							</li>
						))}
					</ul>
				</ConsentCard>
			</div>
		</div>
	);
};

/** The branch, what it's compared with, how much changed and where it stands. */
const Summary = ({ changes, reader }: { changes: Changes; reader: ChangesReader }) => {
	useI18n();
	const of = useStore(reader.store, (state) => state.shownOf ?? state.of);
	const stands = standing(changes);
	return (
		<div className="flex min-w-0 flex-[1_1_240px] flex-wrap items-center gap-x-2.5 gap-y-0.5 pt-1 text-[12px] text-muted-foreground">
			<span className="inline-flex max-w-full min-w-0 items-center gap-[5px] font-[600] text-foreground select-text">
				<GitBranch size={12} strokeWidth={2} aria-hidden className="shrink-0" />
				<span className="truncate" title={changes.branch ?? undefined}>
					{changes.branch ??
						(changes.head === null
							? t("No branch")
							: t("At commit {{commit}}", { commit: changes.head.slice(0, 8) }))}
				</span>
			</span>
			<span className="max-w-full truncate">{comparedWith(of, changes.base)}</span>
			{changes.files_total > 0 ? (
				<span className="inline-flex items-center gap-1.5 text-foreground">
					{filesText(changes.files_total)}
					<PullSize pull={changes} />
				</span>
			) : null}
			{stands ? <span className="max-w-full truncate">{stands}</span> : null}
		</div>
	);
};

/** The switch between the two comparisons, and the branch to compare with. */
const Comparison = ({ reader, changes }: { reader: ChangesReader; changes: Changes | null }) => {
	const { t } = useI18n();
	const of = useStore(reader.store, (state) => state.of);
	const bases = changes?.bases ?? [];
	const base = of.kind === "branch" ? (of.base ?? changes?.base ?? bases[0] ?? null) : null;
	return (
		<>
			<div role="group" aria-label={t("Compare with")} className={cn(SEG, "flex-nowrap")}>
				<button
					type="button"
					className={SEG_ITEM}
					aria-pressed={of.kind === "uncommitted"}
					onClick={() => reader.compare({ kind: "uncommitted" })}
				>
					{t("Not committed")}
				</button>
				<button
					type="button"
					className={SEG_ITEM}
					aria-pressed={of.kind === "branch"}
					onClick={() =>
						of.kind === "branch" || reader.compare({ kind: "branch", base: null })
					}
				>
					{t("Branch")}
				</button>
			</div>
			{base !== null && bases.length > 0 ? (
				<Menu.Root>
					<Menu.Trigger
						aria-label={t("Compare with {{base}}", { base })}
						className="inline-flex h-6 min-w-0 items-center gap-1 rounded-[6px] px-1.5 text-[12px] text-secondary-foreground hover:bg-accent hover:text-foreground"
					>
						<span className="truncate">{base}</span>
						<ChevronDown aria-hidden size={11} strokeWidth={2.2} className="shrink-0" />
					</Menu.Trigger>
					<Menu.Portal>
						<Menu.Positioner
							side="bottom"
							align="start"
							sideOffset={4}
							className="z-[130]"
						>
							<Menu.Popup className={cn(MENU_POPUP, "w-[240px]")}>
								<Menu.RadioGroup
									value={base}
									onValueChange={(next: string) =>
										reader.compare({ kind: "branch", base: next })
									}
								>
									{bases.map((name) => (
										<Menu.RadioItem
											key={name}
											value={name}
											closeOnClick
											className={cn(MENU_ITEM, "text-[12.5px]")}
										>
											<span className="min-w-0 flex-1 truncate">{name}</span>
											<Menu.RadioItemIndicator>
												<Check aria-hidden size={13} strokeWidth={2.4} />
											</Menu.RadioItemIndicator>
										</Menu.RadioItem>
									))}
								</Menu.RadioGroup>
							</Menu.Popup>
						</Menu.Positioner>
					</Menu.Portal>
				</Menu.Root>
			) : null}
		</>
	);
};

// Whether the pane is wide enough for the list at its side.
const useWide = (element: HTMLElement | null): boolean => {
	const [wide, setWide] = useState(false);
	useEffect(() => {
		if (!element) return;
		const observer = new ResizeObserver(([entry]) => {
			// A hidden pane has no width, and keeps its look till it shows.
			if (entry && entry.contentRect.width > 0)
				setWide(entry.contentRect.width >= SIDE_FROM_PX);
		});
		observer.observe(element);
		return () => observer.disconnect();
	}, [element]);
	return wide;
};

/** A Changes pane's contents, which read while `shown`. */
export const ChangesPaneFor = ({ agent, shown: visible }: { agent: AgentId; shown: boolean }) => {
	const { t } = useI18n();
	const services = useServices();
	const reader = useAgentChanges(agent);
	const comments = commentsIn(services);
	const { of, shownOf, shown, reading, error, folded, patches } = useStore(reader.store);
	const exists = useView((s) => s.view.tables.agent.has(agent));
	const workspace = useView((s) => s.view.tables.agent.get(agent)?.workspace);
	const where = useView((s) => {
		const device = workspace && s.view.tables.workspace.get(workspace)?.device;
		return device ? deviceName(s.view, device) : t("this device");
	});
	const draft = useStore(comments.store, (state) => state.drafts[agent] ?? null);
	const [pane, setPane] = useState<HTMLElement | null>(null);
	const wide = useWide(pane);
	const list = useRef<FileListHandle>(null);
	const [top, setTop] = useState<string | null>(null);
	const [jumping, setJumping] = useState(false);
	const work = gitWorkIn(services);
	const runner = useGitRunner(agent);
	const run = useGitRun(agent);
	const running = run?.state === "running";
	const left = useStore(work.store, (state) => leftOf(state, agent));
	const [panel, setPanel] = useState<GitPanel>(null);

	useReadsOnTurns(agent, reader, visible && exists);
	const changes = shown?.kind === "files" ? shown.changes : null;
	useEffect(() => {
		if (changes) comments.judge(agent, changes);
	}, [agent, changes, comments]);

	// Each command that ends changed the checkout, or may have.
	const ended = run && (run.state === "running" ? run.before.length : run);
	useEffect(() => {
		if (ended) reader.refresh();
	}, [ended, reader]);
	const done = run?.state === "done";
	const [wasDone, setWasDone] = useState(done);
	if (done !== wasDone) {
		setWasDone(done);
		if (done) setPanel(null);
	}
	const onTick = useCallback(
		(path: string, on: boolean) => work.tick(agent, [path], on),
		[agent, work]
	);
	const openPanel = (next: GitPanel) => {
		// A commit takes what isn't committed, so that's the list to pick from.
		if (next === "commit") reader.compare({ kind: "uncommitted" });
		setPanel(next);
	};

	const renderBox = useCallback(
		(one: CommentDraft) => <CommentBox agent={agent} draft={one} comments={comments} />,
		[agent, comments]
	);
	const renderNote = useCallback(
		(one: LineComment) => <CommentNote agent={agent} comment={one} comments={comments} />,
		[agent, comments]
	);
	const show = (path: string) => {
		setJumping(false);
		list.current?.show(path);
	};

	if (!exists) return <Empty>{t("This agent isn't here. It may still be starting.")}</Empty>;

	// What you write goes on at the bottom once its lines don't show.
	const held = draft ? patches.get(draft.path) : undefined;
	const inPlace =
		draft !== null &&
		held !== undefined &&
		!folded.has(draft.path) &&
		changes?.files.some((file) => file.path === draft.path) === true &&
		sitsIn(draft, draft.path, held);
	const jumps = changes !== null && changes.files.length >= JUMP_FROM;
	// Looking at the branch puts the commit aside, and its message stays.
	const writing =
		panel === "commit" && !running && of.kind === "uncommitted" && shownOf?.kind === of.kind;
	const switching = shownOf !== null && !sameOf(of, shownOf);

	let body: ReactNode;
	if (shown === null)
		body = error ? (
			<Notice onRetry={reader.refresh}>{error}</Notice>
		) : (
			<Empty>{t("Reading the changes…")}</Empty>
		);
	else if (shown.kind === "too_old")
		body = (
			<Notice onRetry={reader.refresh}>
				{t("Showing changes needs a newer maxd on {{device}}.", { device: where })}
			</Notice>
		);
	else if (shown.kind === "no_checkout")
		body = (
			<Notice onRetry={reader.refresh}>
				{t("This agent's folder isn't in a git checkout.")}
			</Notice>
		);
	else if (shown.kind === "needs_trust")
		body = <TrustCard settings={shown.settings} where={where} onAgree={reader.agree} />;
	else if (shown.changes.files.length === 0)
		body = <Empty>{nothingChanged(shownOf ?? of, shown.changes.base)}</Empty>;
	else
		body = (
			<div className="flex h-full min-h-0">
				<FileList
					ref={list}
					agent={agent}
					changes={shown.changes}
					reader={reader}
					comments={comments}
					left={writing && runner.blocked === undefined ? left : null}
					onTick={onTick}
					renderBox={renderBox}
					renderNote={renderNote}
					onTop={setTop}
				/>
				{jumps && wide ? (
					<JumpList
						files={shown.changes.files}
						current={top}
						onPick={show}
						className="w-[220px] shrink-0 border-l border-border"
					/>
				) : null}
			</div>
		);

	return (
		<section
			ref={setPane}
			aria-label={t("Changes")}
			className="flex h-full min-h-0 flex-col bg-background"
		>
			{visible ? <Follow agent={agent} reader={reader} /> : null}
			<header className="shrink-0 border-b border-border">
				<div className="flex min-h-10 flex-wrap items-start gap-2 py-2 pr-2 pl-3">
					{changes ? (
						<Summary changes={changes} reader={reader} />
					) : (
						<span className="flex-1 text-[12px] font-[600] text-foreground">
							{t("Changes")}
						</span>
					)}
					<span className="ml-auto flex shrink-0 items-center gap-1.5">
						{changes ? (
							<GitButtons
								agent={agent}
								changes={changes}
								runner={runner}
								running={running}
								panel={writing || panel === "pull" ? panel : null}
								onPanel={openPanel}
							/>
						) : null}
						<button
							type="button"
							aria-label={t("Refresh")}
							title={t("Refresh")}
							aria-busy={reading}
							onClick={reader.refresh}
							className="grid size-6 shrink-0 place-items-center rounded-[5px] text-muted-foreground hover:bg-accent hover:text-foreground"
						>
							<RefreshCw
								aria-hidden
								size={13}
								strokeWidth={2}
								className={reading ? "motion-safe:animate-spin" : undefined}
							/>
						</button>
					</span>
				</div>
				{shown === null || changes ? (
					<div className="flex items-center gap-2 px-3 pb-2">
						<Comparison reader={reader} changes={changes} />
						{jumps && !wide ? (
							<Popover open={jumping} onOpenChange={setJumping}>
								<PopoverTrigger
									aria-label={t("Go to a file")}
									title={t("Go to a file")}
									className="ml-auto grid size-6 shrink-0 place-items-center rounded-[5px] text-muted-foreground hover:bg-accent hover:text-foreground"
								>
									<List aria-hidden size={14} strokeWidth={2} />
								</PopoverTrigger>
								<PopoverPopup align="end" finalFocus={false}>
									<JumpList
										files={changes.files}
										current={top}
										onPick={show}
										className="h-[320px] w-[280px]"
									/>
								</PopoverPopup>
							</Popover>
						) : null}
					</div>
				) : null}
			</header>
			{error && shown !== null ? (
				<div className="flex items-center gap-3 border-b border-border px-3 py-1.5">
					<p role="alert" className="min-w-0 flex-1 text-[11.5px] text-status-error-text">
						{error}
					</p>
					<button
						type="button"
						onClick={reader.refresh}
						className="shrink-0 text-[11.5px] text-foreground hover:underline"
					>
						{t("Try again")}
					</button>
				</div>
			) : null}
			{run ? <GitRunStatus agent={agent} run={run} /> : null}
			{changes && (writing || (!running && (panel === "push" || panel === "pull"))) ? (
				<GitPanelFor agent={agent} changes={changes} runner={runner} panel={panel} />
			) : null}
			<div
				className={cn("min-h-0 flex-1", switching && "opacity-50")}
				aria-busy={reading && shown === null}
			>
				{body}
			</div>
			<CommentsBar agent={agent} stray={inPlace ? null : draft} onShow={show} />
		</section>
	);
};
