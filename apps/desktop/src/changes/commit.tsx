// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Commit and Push in the Changes pane: the buttons at its top, the panel a
// commit is written in, and how the command goes, with its own card while
// it runs or once it failed.

import { CircleCheck, CircleX, X } from "lucide-react";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";

import { Spinner } from "@/agent-view/icons";
import { UserRunCard } from "@/agent-view/items/user-run";
import { useTimeline } from "@/agent-view/use-timeline";
import { type Services, useServices, useView } from "@/app/services";
import { requestConfirm } from "@/components/confirm";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import { PRIMARY, SECONDARY } from "@/settings/controls";
import { type RowContext, RowProvider } from "@maxhq/shared/agent-view/context";
import type { AgentId, Changes } from "@maxhq/shared/bindings";
import { cleanMessage, commitCommand, pushCommand } from "@maxhq/shared/changes/git-commands";
import { type GitRunner, pushPlan } from "@maxhq/shared/changes/git-state";
import {
	draftOf,
	type GitRun,
	type GitStep,
	leftOf,
	runText,
} from "@maxhq/shared/changes/git-work";
import { t, formatNumber, useI18n } from "@maxhq/shared/i18n";
import { userRunOf } from "@maxhq/shared/terminal/output";
import { isRemoteDevice } from "@/ports";

import { SMALL } from "./comments";
import { commandReturnHint } from "./keys";
import { gitWorkIn } from "./git-work";

/** What's open under the pane's top. */
export type GitPanel = "commit" | "push" | null;

/** Asks before a push to a branch others start from. */
const agreesToPush = async (services: Services, branch: string): Promise<boolean> =>
	requestConfirm(services, {
		title: t("Push to {{branch}}?", { branch }),
		detail: t("Others start from this branch, and a push goes there without a review."),
		action: t("Push"),
	});

/** Commit and Push. Each shows only when there may be something for it to do. */
export const GitButtons = ({
	agent,
	changes,
	runner,
	running,
	panel,
	onPanel,
}: {
	agent: AgentId;
	changes: Changes;
	runner: GitRunner;
	running: boolean;
	panel: GitPanel;
	onPanel: (panel: GitPanel) => void;
}) => {
	const { t } = useI18n();
	const services = useServices();
	const plan = pushPlan(changes);
	const push = async () => {
		if (runner.blocked !== undefined || plan.kind !== "ready") return onPanel("push");
		const { target, asks } = plan;
		if (asks && !(await agreesToPush(services, target.to))) return;
		onPanel(null);
		gitWorkIn(services).run(agent, runner.agent, [
			{ kind: "push", command: pushCommand(runner.shell, changes.root, target) },
		]);
	};
	return (
		<>
			<button
				type="button"
				className={cn(SECONDARY, SMALL)}
				aria-expanded={panel === "commit"}
				disabled={running}
				onClick={() => onPanel(panel === "commit" ? null : "commit")}
			>
				{t("Commit")}
			</button>
			{plan.kind === "nothing" ? null : (
				<button
					type="button"
					className={cn(SECONDARY, SMALL)}
					title={
						plan.kind === "ready"
							? t("Push {{countText}} commits to {{branch}}", {
									count: plan.commits,
									countText: formatNumber(plan.commits),
									branch: `${plan.target.remote}/${plan.target.to}`,
								})
							: undefined
					}
					disabled={running}
					onClick={() => void push()}
				>
					{t("Push")}
				</button>
			)}
		</>
	);
};

const NOTE = "text-[11.5px] text-muted-foreground";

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

	const able = useMemo(() => changes.files.filter((file) => !file.conflict), [changes.files]);
	const picked = useMemo(
		() => new Set(able.flatMap(({ path }) => (left.has(path) ? [] : [path]))),
		[able, left]
	);
	const conflicts = changes.files.length - able.length;
	const all = picked.size === able.length;
	const ready = picked.size > 0 && cleanMessage(message) !== "";
	const after = pushPlan(changes, 1);

	const commit = async (push: boolean) => {
		if (!ready) return;
		setFailure(null);
		const text = cleanMessage(message);
		const made = commitCommand(runner.shell, { changes, picked, message: text });
		if ("tooLong" in made) {
			setFailure(
				t("That's too many files for one command. Commit all of them, or fewer at a time.")
			);
			return;
		}
		const steps: GitStep[] = [
			{ kind: "commit", command: made.command, message: text, branch: changes.branch },
		];
		if (push && after.kind === "ready") {
			if (after.asks && !(await agreesToPush(services, after.target.to))) return;
			steps.push({
				kind: "push",
				command: pushCommand(runner.shell, changes.root, after.target),
			});
		}
		work.run(agent, runner.agent, steps);
	};
	const onKeyDown = (event: KeyboardEvent) => {
		if (event.nativeEvent.isComposing || event.key !== "Enter") return;
		if (!event.metaKey && !event.ctrlKey) return;
		event.preventDefault();
		event.stopPropagation();
		void commit(false);
	};
	return (
		<>
			<textarea
				ref={field}
				rows={3}
				value={message}
				onChange={(event) => work.setMessage(agent, event.target.value)}
				onKeyDown={onKeyDown}
				aria-label={t("Commit message")}
				placeholder={t("Commit message")}
				className="block max-h-[40vh] w-full resize-y rounded-[7px] border border-border bg-subpanel px-2.5 py-1.5 text-[12.5px] leading-[18px] text-foreground outline-none placeholder:text-subtle-foreground focus:border-primary focus:shadow-focus"
			/>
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

/** What's open under the top: the commit you're writing, or why a button can't do its work. */
export const GitPanelFor = ({
	agent,
	changes,
	runner,
	panel,
}: {
	agent: AgentId;
	changes: Changes;
	runner: GitRunner;
	panel: GitPanel;
}) => {
	const { t } = useI18n();
	if (panel === null) return null;
	const plan = pushPlan(changes);
	return (
		<section
			aria-label={panel === "commit" ? t("Commit") : t("Push")}
			className="flex shrink-0 flex-col gap-2 border-b border-border px-3 py-2.5"
		>
			{runner.blocked !== undefined ? (
				<p className="text-[12px] text-secondary-foreground">{runner.blocked}</p>
			) : panel === "commit" ? (
				<CommitForm agent={agent} changes={changes} runner={runner} />
			) : plan.kind === "behind" ? (
				<p className="text-[12px] text-secondary-foreground">
					{t(
						"{{upstream}} has {{countText}} commits this branch doesn't. Bring them in first, then push.",
						{
							upstream: plan.upstream,
							count: plan.commits,
							countText: formatNumber(plan.commits),
						}
					)}
				</p>
			) : null}
		</section>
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

const DOING: Record<GitStep["kind"], () => string> = {
	commit: () => t("Committing…"),
	push: () => t("Pushing…"),
};

/** How the last commit or push goes or went. */
export const GitRunStatus = ({ agent, run }: { agent: AgentId; run: GitRun }) => {
	const { t } = useI18n();
	const work = gitWorkIn(useServices());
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
					{runText(run) ?? DOING[run.step.kind]()}
				</span>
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
			{run.state === "done" ? null : (
				<div className="min-h-0 overflow-y-auto">
					<RunCard key={run.terminal} run={run} />
				</div>
			)}
		</section>
	);
};
