// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Commit, Push and Open PR in the Changes pane: the buttons at its top, the
// panels a commit and a pull request are written in, and how the command goes, with its own card while
// it runs or once it failed.

import { CircleCheck, CircleX, X } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";

import { Spinner } from "@/agent-view/icons";
import { UserRunCard } from "@/agent-view/items/user-run";
import { useTimeline } from "@/agent-view/use-timeline";
import { openAgent } from "@/app/open-agent";
import { type Services, useServices, useView } from "@/app/services";
import { requestConfirm } from "@/components/confirm";
import { Checkbox } from "@/components/ui/checkbox";
import { carefulKeys } from "@/lib/careful-form";
import { useFocusHandOff } from "@/lib/focus";
import { PlainBox } from "@/speech/plain-box";
import { cn } from "@/lib/utils";
import { PullButton } from "@/pulls/chip";
import { FIELD, PRIMARY, SECONDARY } from "@/settings/controls";
import { openSettings } from "@/settings/store";
import { type RowContext, RowProvider } from "@maxhq/shared/agent-view/context";
import type { AgentId, Changes } from "@maxhq/shared/bindings";
import {
	askText,
	behindText,
	commitForm,
	commitSteps,
	type NewPullOffer,
	pullForm,
	pullSteps,
	pushQuestion,
	pushStep,
	pushText,
} from "@maxhq/shared/changes/git-form";
import { commitField, pullField } from "@maxhq/shared/changes/drafting/write";
import { type GitRunner, pushPlan } from "@maxhq/shared/changes/git-state";
import {
	doingText,
	draftOf,
	type GitRun,
	leftOf,
	type PullDraft,
	runText,
} from "@maxhq/shared/changes/git-work";
import {
	agentTerms,
	MAX_PULL_BODY,
	MAX_PULL_TITLE,
	pullOffer,
	signInBlock,
} from "@maxhq/shared/changes/pull-offer";
import type { ForgeTerms } from "@maxhq/shared/forge/terms";
import { useI18n } from "@maxhq/shared/i18n";
import { useNow } from "@maxhq/shared/lib/clock";
import { quoteInbox } from "@maxhq/shared/pills/quote-inbox";
import { userRunOf } from "@maxhq/shared/terminal/output";
import type { TourMark } from "@maxhq/shared/tour/marks";
import { isRemoteDevice } from "@/ports";
import { tourMark } from "@/tour/mark";

import { SMALL } from "./comments";
import { DraftButtons, DraftNote, useDraft } from "./draft";
import { commandReturnHint } from "./keys";
import { gitWorkIn } from "./git-work";

/** What's open under the pane's top. */
export type GitPanel = "commit" | "push" | "pull" | null;

/** Asks before a push to a branch others start from. */
const agreesToPush = async (services: Services, branch: string): Promise<boolean> =>
	requestConfirm(services, pushQuestion(branch));

/** The agent's words for a pull request, or null for a project on no forge the app knows. */
const useTerms = (agent: AgentId): ForgeTerms | null => useView((s) => agentTerms(s.view, agent));

/** A button that opens a form, which looks pressed while its form shows. */
const OPENS = cn(
	SECONDARY,
	SMALL,
	"aria-expanded:bg-selected aria-expanded:enabled:hover:bg-selected"
);

/** Commit, Push and Open PR. Each shows only when there may be something for it to do. */
export const GitButtons = ({
	agent,
	changes,
	nothing,
	runner,
	running,
	panel,
	onPanel,
}: {
	agent: AgentId;
	changes: Changes;
	/** Whether the list shows there's nothing to commit. */
	nothing: boolean;
	runner: GitRunner;
	running: boolean;
	panel: GitPanel;
	onPanel: (panel: GitPanel) => void;
}) => {
	const { t } = useI18n();
	const services = useServices();
	const plan = pushPlan(changes);
	const record = useView((s) => s.view.tables.agent.get(agent));
	const terms = useTerms(agent);
	const offer = useMemo(() => pullOffer(changes, record), [changes, record]);
	const push = async () => {
		if (runner.blocked !== undefined || plan.kind !== "ready") return onPanel("push");
		if (plan.asks && !(await agreesToPush(services, plan.target.to))) return;
		onPanel(null);
		gitWorkIn(services).run(agent, runner.agent, [pushStep(runner, changes, plan)]);
	};
	return (
		<>
			<button
				type="button"
				className={OPENS}
				data-opens="commit"
				{...tourMark("commit")}
				aria-expanded={panel === "commit"}
				disabled={running || nothing}
				title={nothing ? t("Everything is committed.") : undefined}
				onClick={() => onPanel(panel === "commit" ? null : "commit")}
			>
				{t("Commit")}
			</button>
			{plan.kind === "nothing" ? null : (
				<button
					type="button"
					className={cn(SECONDARY, SMALL)}
					title={plan.kind === "ready" ? pushText(plan) : undefined}
					disabled={running}
					onClick={() => void push()}
				>
					{t("Push")}
				</button>
			)}
			{offer.kind === "open" && record ? (
				<PullButton agent={record} pull={offer.link.key} />
			) : offer.kind === "offer" && terms ? (
				<button
					type="button"
					className={OPENS}
					data-opens="pull"
					aria-expanded={panel === "pull"}
					disabled={running}
					onClick={() => onPanel(panel === "pull" ? null : "pull")}
				>
					{t("Open {{short}}", { short: terms.short })}
				</button>
			) : null}
		</>
	);
};

const NOTE = "text-[11.5px] text-muted-foreground";
const PANEL = "flex shrink-0 flex-col gap-2 border-b border-border px-3 py-2.5";
const AREA =
	"block max-h-[40vh] w-full resize-y rounded-[7px] border border-border bg-subpanel px-2.5 py-1.5 text-[12.5px] leading-[18px] text-foreground outline-none placeholder:text-subtle-foreground focus:border-primary focus:shadow-focus";

/** The message, which files go in, and the buttons that commit them. */
const CommitForm = ({
	agent,
	changes,
	runner,
}: {
	agent: AgentId;
	changes: Changes;
	runner: Extract<GitRunner, { agent: AgentId }>;
}) => {
	const { t } = useI18n();
	const services = useServices();
	const work = gitWorkIn(services);
	const { message } = useStore(work.store, (state) => draftOf(state, agent));
	const left = useStore(work.store, (state) => leftOf(state, agent));
	const field = useRef<HTMLTextAreaElement>(null);
	const [failure, setFailure] = useState<string | null>(null);
	useEffect(() => field.current?.focus(), []);

	const form = useMemo(() => commitForm(changes, left, message), [changes, left, message]);
	const { able, picked, conflicts, ready, after } = form;
	const all = picked.size === able.length;
	const written = useDraft(
		{ agent, kind: "commit", changes, picked },
		useMemo(() => commitField(work, agent), [work, agent])
	);

	const commit = async (push: boolean) => {
		if (!ready || !written.use()) return;
		const { steps, failure } = commitSteps(runner, changes, form, message, push);
		setFailure(failure ?? null);
		if (!steps) return;
		if (push && after.kind === "ready" && after.asks)
			if (!(await agreesToPush(services, after.target.to))) return;
		work.run(agent, runner.agent, steps);
	};
	const onKeyDown = (event: KeyboardEvent) => {
		if (event.nativeEvent.isComposing || written.onKeyDown(event)) return;
		if (event.key !== "Enter") return;
		if (!event.metaKey && !event.ctrlKey) return;
		event.preventDefault();
		event.stopPropagation();
		if (!event.repeat) void commit(false);
	};
	return (
		<>
			<PlainBox>
				<textarea
					ref={field}
					rows={4}
					value={message}
					onChange={(event) => {
						work.setMessage(agent, event.target.value);
						written.typed();
					}}
					onKeyDown={onKeyDown}
					aria-label={t("Commit message")}
					placeholder={t("Commit message")}
					className={cn(AREA, "pb-8")}
				/>
				{/* Left of the microphone, which shares the corner. */}
				<DraftButtons
					draft={written}
					label={t("Draft")}
					disabled={picked.size === 0}
					className="absolute right-9 bottom-1.5"
				/>
			</PlainBox>
			<DraftNote draft={written} />
			<div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
				<label className="inline-flex items-center gap-2 text-[12px] text-foreground">
					<Checkbox
						aria-label={t("Every file")}
						checked={all && able.length > 0}
						disabled={able.length === 0}
						onCheckedChange={(on) =>
							work.tick(
								agent,
								able.map(({ path }) => path),
								on
							)
						}
					/>
					{t("{{picked, number}} of {{total, number}} files", {
						picked: picked.size,
						total: changes.files.length,
					})}
				</label>
				<span className={NOTE}>{t("Runs the repository's commit hooks")}</span>
				<span className="ml-auto flex items-center gap-1.5">
					{after.kind === "ready" ? (
						<button
							type="button"
							className={cn(SECONDARY, SMALL)}
							disabled={!ready}
							onClick={() => void commit(true)}
						>
							{t("Commit and push")}
						</button>
					) : null}
					<button
						type="button"
						className={cn(PRIMARY, SMALL)}
						title={commandReturnHint()}
						disabled={!ready}
						onClick={() => void commit(false)}
					>
						{t("Commit")}
					</button>
				</span>
			</div>
			{conflicts > 0 ? (
				<p className={NOTE}>
					{t(
						"A file in conflict can't be committed. During a merge, git commits nothing until every conflict is resolved."
					)}
				</p>
			) : null}
			{failure ? (
				<p role="alert" className="text-[11.5px] text-status-error-text">
					{failure}
				</p>
			) : null}
		</>
	);
};

/** The pull request's form. It goes out under your name, so only its own button or ⌘Return opens it. */
const PullForm = ({
	agent,
	changes,
	uncommitted,
	runner,
	offer,
	terms,
	onBase,
}: {
	agent: AgentId;
	changes: Changes;
	uncommitted: number | null;
	runner: GitRunner;
	offer: NewPullOffer;
	terms: ForgeTerms;
	/** Shows what the branch adds to the base you picked. */
	onBase: (base: string) => void;
}) => {
	const { t } = useI18n();
	const services = useServices();
	const work = gitWorkIn(services);
	const typed = useStore(work.store, (state) => draftOf(state, agent));
	const now = useNow(5000);
	// Asked before anything goes out, since a push for nothing can't be taken back.
	const block = useView(useShallow((s) => signInBlock(s.view, now, agent)));
	const { head, bases, pushes } = offer;
	const form = pullForm(changes, offer, typed, { runner, block, uncommitted });
	const { draft, base, stuck, signIn, note, ready } = form;
	const field = useRef<HTMLInputElement>(null);
	useEffect(() => field.current?.focus(), []);
	const set = (over: Partial<PullDraft>) => work.setPull(agent, { ...draft, ...over });
	const written = useDraft(
		{ agent, kind: "pull", changes, base, body: draft.body },
		useMemo(() => pullField(work, agent), [work, agent])
	);
	const type = (over: Partial<PullDraft>) => {
		set(over);
		written.typed();
	};
	const open = () => {
		if (!ready || !written.use()) return;
		const { runner: who, steps } = pullSteps(agent, runner, changes, offer, form);
		work.run(agent, who, steps);
	};
	return (
		<form
			className="flex flex-col gap-2"
			onSubmit={(event) => {
				event.preventDefault();
				open();
			}}
			onKeyDown={carefulKeys}
		>
			<div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-muted-foreground">
				<span className="max-w-full min-w-0 truncate font-mono text-foreground">
					{head}
				</span>
				{t("into")}
				<select
					aria-label={t("Into which branch")}
					value={base}
					onChange={(event) => {
						set({ base: event.target.value });
						onBase(event.target.value);
					}}
					className="h-6 max-w-full rounded-[6px] border border-border bg-subpanel px-1.5 font-mono text-[12px] text-foreground outline-none focus:border-primary"
				>
					{bases.map((name) => (
						<option key={name} value={name}>
							{name}
						</option>
					))}
				</select>
			</div>
			<input
				ref={field}
				aria-label={t("Title")}
				placeholder={t("Title")}
				value={draft.title}
				maxLength={MAX_PULL_TITLE}
				onChange={(event) => type({ title: event.target.value })}
				onKeyDown={written.onKeyDown}
				className={FIELD}
			/>
			<PlainBox>
				<textarea
					aria-label={t("Description")}
					placeholder={t("Description, in Markdown")}
					rows={6}
					value={draft.body}
					maxLength={MAX_PULL_BODY}
					onChange={(event) => type({ body: event.target.value })}
					onKeyDown={written.onKeyDown}
					className={cn(AREA, "pb-8")}
				/>
				{/* Draft alone is the box below, for one that isn't ready for review. */}
				<DraftButtons
					draft={written}
					label={t("Draft text")}
					// The text it starts with isn't kept until you change it.
					onWrite={() => set({})}
					className="absolute right-9 bottom-1.5"
				/>
			</PlainBox>
			<DraftNote draft={written} />
			<div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
				<label className="inline-flex items-center gap-2 text-[12px] text-foreground">
					<Checkbox
						aria-label={t("Draft")}
						checked={draft.draft}
						onCheckedChange={(on) => set({ draft: on })}
					/>
					{t("Draft")}
				</label>
				<span className={NOTE}>
					{t("Opens under your name on {{forge}}", { forge: terms.name })}
				</span>
				{signIn ? (
					<button
						type="button"
						className={cn(PRIMARY, SMALL, "ml-auto")}
						onClick={() => openSettings(services, { kind: "login", login: signIn })}
					>
						{t("Sign in to {{forge}}", { forge: terms.name })}
					</button>
				) : (
					<button
						type="submit"
						className={cn(PRIMARY, SMALL, "ml-auto")}
						title={commandReturnHint()}
						disabled={!ready}
					>
						{pushes
							? t("Push and open {{short}}", { short: terms.short })
							: t("Open {{short}}", { short: terms.short })}
					</button>
				)}
			</div>
			{stuck !== null ? (
				<p className="text-[12px] text-secondary-foreground">{stuck}</p>
			) : null}
			{note !== null ? <p className={NOTE}>{note}</p> : null}
		</form>
	);
};

/** Why MaxHQ can't commit or push here, and the way to have the agent do it. */
const Blocked = ({
	agent,
	kind,
	runner,
}: {
	agent: AgentId;
	kind: "commit" | "push";
	runner: Extract<GitRunner, { blocked: string }>;
}) => {
	const { t } = useI18n();
	const services = useServices();
	const ask = () => {
		quoteInbox.sendText(agent, askText(kind), true);
		openAgent(services, agent);
	};
	return (
		<div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
			<p role="status" className="min-w-0 flex-[1_1_240px] text-[12px] text-foreground">
				{runner.blocked}
			</p>
			{runner.agentCan ? (
				<button type="button" className={cn(SECONDARY, SMALL)} onClick={ask}>
					{kind === "commit" ? t("Ask the agent to commit") : t("Ask the agent to push")}
				</button>
			) : null}
		</div>
	);
};

/** A form under the pane's top. It goes as its work starts, and the pane takes the focus. */
const FormPanel = ({
	label,
	mark,
	onKeyDown,
	children,
}: {
	label: string;
	mark?: TourMark;
	onKeyDown: (event: KeyboardEvent) => void;
	children: ReactNode;
}) => {
	const part = useRef<HTMLElement>(null);
	useFocusHandOff(part);
	return (
		<section
			ref={part}
			{...(mark ? tourMark(mark) : null)}
			aria-label={label}
			className={PANEL}
			onKeyDown={onKeyDown}
		>
			{children}
		</section>
	);
};

/**
 * What's open under the top: the commit or the request you're writing, or
 * why a button can't do its work. Esc closes it, and what you wrote stays.
 */
export const GitPanelFor = ({
	agent,
	changes,
	uncommitted,
	runner,
	panel,
	onBase,
	onClose,
}: {
	agent: AgentId;
	changes: Changes;
	/** How many files aren't committed, or null while that isn't known. */
	uncommitted: number | null;
	runner: GitRunner;
	panel: GitPanel;
	/** Shows what the branch adds to a base, as its forge names it. */
	onBase: (base: string) => void;
	onClose: () => void;
}) => {
	const { t } = useI18n();
	const onKeyDown = (event: KeyboardEvent) => {
		if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
		event.preventDefault();
		event.stopPropagation();
		onClose();
	};
	const record = useView((s) => s.view.tables.agent.get(agent));
	const terms = useTerms(agent);
	if (panel === null) return null;
	const plan = pushPlan(changes);
	if (panel === "pull") {
		const offer = pullOffer(changes, record);
		if (offer.kind !== "offer" || !terms) return null;
		return (
			<FormPanel label={t("Open {{short}}", { short: terms.short })} onKeyDown={onKeyDown}>
				<PullForm
					agent={agent}
					changes={changes}
					uncommitted={uncommitted}
					runner={runner}
					offer={offer}
					terms={terms}
					onBase={onBase}
				/>
			</FormPanel>
		);
	}
	return (
		<FormPanel
			label={panel === "commit" ? t("Commit") : t("Push")}
			mark={panel === "commit" ? "commit-form" : undefined}
			onKeyDown={onKeyDown}
		>
			{runner.blocked !== undefined ? (
				<Blocked agent={agent} kind={panel} runner={runner} />
			) : panel === "commit" ? (
				<CommitForm agent={agent} changes={changes} runner={runner} />
			) : plan.kind === "behind" ? (
				<p className="text-[12px] text-secondary-foreground">{behindText(plan)}</p>
			) : null}
		</FormPanel>
	);
};

const noSubAgents = () => {};

/** The command's own card, the one the conversation has. */
const RunCard = ({ run }: { run: GitRun }) => {
	const { source } = useServices();
	const timeline = useTimeline(run.runner);
	const item = useStore(timeline.store, (state) =>
		run.terminal === null ? undefined : userRunOf(state, run.terminal)
	);
	const vendor = useView((s) => s.view.tables.agent.get(run.runner)?.vendor);
	const device = item?.device;
	const remote = useView((s) => (device ? isRemoteDevice(s.view, device) : false));
	const row = useMemo<RowContext | null>(
		() =>
			vendor
				? {
						agent: run.runner,
						vendor,
						timeline: timeline.store,
						readOnly: false,
						remote,
						answer: (attention, answer, refs) => source.answer(attention, answer, refs),
						subAgentsShown: false,
						toggleSubAgents: noSubAgents,
					}
				: null,
		[run.runner, vendor, timeline.store, remote, source]
	);
	if (!item || !row) return null;
	return (
		<RowProvider value={row}>
			<UserRunCard item={item} opened />
		</RowProvider>
	);
};

/** How the last commit or push goes or went. */
export const GitRunStatus = ({ agent, run }: { agent: AgentId; run: GitRun }) => {
	const { t } = useI18n();
	const work = gitWorkIn(useServices());
	const record = useView((s) => s.view.tables.agent.get(agent));
	const terms = useTerms(agent) ?? undefined;
	const running = run.state === "running";
	const failed = run.state === "failed";
	return (
		<section
			aria-label={t("Git")}
			className="flex max-h-[50%] shrink-0 flex-col border-b border-border px-3 py-2"
		>
			<div className="flex items-center gap-2 text-[12px]">
				{running ? (
					<Spinner size={12} />
				) : failed ? (
					<CircleX aria-hidden size={13} className="shrink-0 text-status-error-text" />
				) : (
					<CircleCheck
						aria-hidden
						size={13}
						className="shrink-0 text-status-ready-text"
					/>
				)}
				<span
					role="status"
					className={cn(
						"min-w-0 flex-1",
						failed ? "text-status-error-text" : "text-foreground"
					)}
				>
					{runText(run, terms) ?? doingText(run)}
				</span>
				{/* A linked one has its chip in the button's place already. */}
				{run.opened?.link_problem != null && record ? (
					<PullButton agent={record} pull={run.opened.pull} />
				) : null}
				{running ? null : (
					<button
						type="button"
						aria-label={t("Dismiss")}
						onClick={() => work.dismiss(agent)}
						className="grid size-[18px] shrink-0 place-items-center rounded-[5px] text-muted-foreground hover:bg-accent hover:text-foreground"
					>
						<X aria-hidden size={11} strokeWidth={2.4} />
					</button>
				)}
			</div>
			{run.state === "done" || run.step.kind === "open" ? null : (
				<div className="min-h-0 overflow-y-auto">
					<RunCard key={run.terminal} run={run} />
				</div>
			)}
		</section>
	);
};
