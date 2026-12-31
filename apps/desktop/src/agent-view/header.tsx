// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The strip above a conversation: what the agent is doing, its title,
// account and model, its PR chips, then how full its context is, where it
// runs, which opens the workspace's ports, its folder, marked when it's a
// git worktree of the agent's own, how many files changed, which
// opens them, its git branch, which a click copies, Run for the project's
// commands, Open in for an editor, and a
// More menu, with who started it below for one the agent tools started,
// the device it moved from with a way back to the old agent, the
// scheduled tasks that reach it, a chip when it may run or reach agents
// itself, one for each agent it controls or that controls it through a
// Control pill, one for each test machine it leases, one for its latest
// workflow run, and one when it restarts for changed skills. Linking a PR
// opens a field under the strip, and a double-click on the title, as in
// the sidebar, turns it into one. The model picker and the menu act only on
// agents MaxHQ holds, and the strip says below itself when an action fails.
// In a narrow pane the PR chips fold to the first and "+N", and the labels
// on the right fold to their icons, and then go, in the order `header-fit`
// sets, so they never run into each other. A chip that has no room goes
// whole, the last ones first. The title and the More menu always show.

import { Bot, Check, CircleAlert, Folder, FolderGit2, GitBranch, X } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";

import { AccessSheet, agentHolder, canAllow, useHeld } from "@/agent-tools/access-sheet";
import { ControlChips, useControlChipCount } from "@/agent-tools/control-chips";
import { ReachersSheet, useReachers } from "@/agent-tools/reachers-sheet";
import { confirmAndDelete } from "@/app/delete-agents";
import { renamesOf, useShownTitle } from "@/app/rename";
import { useServices, useSteadyView, useView } from "@/app/services";
import { ChangesChip, useChangedFiles } from "@/changes/chip";
import { AgentCliItems } from "@/clis/cli-lines";
import { copyLabel, CopyStatus, useCopy } from "@/components/copy-button";
import { RenameInput } from "@/components/rename-input";
import { CutText } from "@/components/ui/cut-text";
import { ModelPicker } from "@/composer";
import { localMenu } from "@/composer/local-menu";
import type { ActionResult } from "@maxhq/shared/data/source";
import type { Agent, AgentId, ContextUsage, Permission } from "@maxhq/shared/bindings";
import { useNow } from "@maxhq/shared/lib/clock";
import { panesOf } from "@/layout/panes";
import { useFold } from "@/lib/use-fold";
import { cn } from "@/lib/utils";
import { WorkspacePorts } from "@/ports";
import { RunButton, useRunLines } from "@/project-commands/run-menu";

import { HeaderActivityDot } from "./header-dot";
import { LinkPullPopover, PullChips } from "@/pulls/chip";
import { Automations } from "@/tasks/automations";
import { SkillsRestartChip } from "@/skills/restart-chip";
import { LeaseChips } from "@/test-hosts/lease-chips";
import { HeaderRunChipFor } from "@/workflow/containers";
import { useTerminalActions } from "@/terminal";
import { supportsTerminals } from "@maxhq/shared/terminal/select";
import { limitsLine } from "@maxhq/shared/agent-tools/scope";
import { shownPulls } from "@maxhq/shared/pulls/links";
import { formatContext } from "@maxhq/shared/status/format";
import { agentCompactsAt, compactsAtText, compactTick } from "@maxhq/shared/settings/compact-at";
import { deletableAgents } from "@maxhq/shared/ui/delete-agents";
import { renameAgent } from "@maxhq/shared/ui/rename-agent";
import { modelsOf, movesOf, startedByLine } from "@maxhq/shared/view/select";
import { agentKind, agentMark, kindName } from "@maxhq/shared/status/agent-kind";
import { accountName } from "@maxhq/shared/status/usage";

import { failureOf } from "@maxhq/shared/agent-view/answer";
import { picksModel } from "@maxhq/shared/agent-view/controls";
import { nameOf } from "@maxhq/shared/folders/path";
import { foldedAt, headerNeeds } from "@maxhq/shared/agent-view/header-fit";
import { agentDevice, canMove, moveBlocked } from "@maxhq/shared/agent-view/move-agent";
import { pickModel, queuedModel, switchLook } from "@maxhq/shared/agent-view/switching";
import { accessChip, reachWord, takesAgentAccess } from "@maxhq/shared/agent-access/grant";
import { AgentMenu } from "./header-menu";
import { VendorIcon } from "./icons";
import { headerAsks } from "./header-asks";
import { McpDialog } from "./mcp";
import { MoveDialog } from "./move-dialog";
import { MovedFrom } from "./moved-banner";
import { OpenInButton } from "./open-in";
import { t as translate, useI18n } from "@maxhq/shared/i18n";

/**
 * Which labels the strip folds, from its width and how many chips it shows
 * after the model. It renders again only when that changes.
 */
const useFolded = (
	strip: RefObject<HTMLElement | null>,
	chips: number,
	pull: boolean,
	run: boolean
) => foldedAt(useFold(strip, { needs: headerNeeds(chips, pull, run) }));

// How full the context window is, with a tick where the agent compacts
// when that comes before the window's end. It reads the tokens itself, as
// they move several times a second while the agent works.
const ContextMeter = ({
	agent,
	context,
	compactsAt,
	folded,
}: {
	agent: AgentId;
	/** The context as the header has it. */
	context: ContextUsage;
	compactsAt: number | null;
	folded: boolean;
}) => {
	useI18n();
	const live = useView((s) => s.view.tables.agent.get(agent)?.context) ?? context;
	const { used_tokens: used, window_tokens: window } = live;
	const percent = window > 0 ? Math.min(100, (used / window) * 100) : 0;
	const text = formatContext(used, window);
	const tick = compactTick(compactsAt, window);
	const compacts = tick === null || compactsAt === null ? null : compactsAtText(compactsAt);
	const label =
		compacts === null
			? translate("Context window, {{text}} used", { text: text })
			: translate("Context window, {{text}} used. {{compacts}}", { text, compacts });
	return (
		<span
			role="img"
			aria-label={label}
			title={folded ? label : (compacts ?? undefined)}
			className={cn(
				"inline-flex h-6 shrink-0 items-center gap-1.5 text-secondary-foreground tabular-nums",
				folded ? null : "px-1.5"
			)}
		>
			<span aria-hidden className="relative flex h-2.5 w-9 items-center">
				<span className="h-1 w-full overflow-hidden rounded-[2px] bg-track">
					<span
						className={cn("block h-1", percent >= 85 ? "bg-status-busy" : "bg-primary")}
						style={{ width: `${percent}%` }}
					/>
				</span>
				{tick === null ? null : (
					<span
						className="absolute inset-y-0 w-px -translate-x-1/2 bg-muted-foreground"
						style={{ left: `${tick}%` }}
					/>
				)}
			</span>
			{folded ? null : text}
		</span>
	);
};

// A folder or a branch with its words, which leave a long title more room
// where the header isn't at its widest.
const PLACE = "max-w-28 @min-[1300px]/header:max-w-40";

/** The agent's git branch, which a click copies. */
const BranchChip = ({ branch, folded }: { branch: string; folded: boolean }) => {
	useI18n();
	const [state, copy] = useCopy();
	const Icon = state === "copied" ? Check : state === "failed" ? CircleAlert : GitBranch;
	return (
		<>
			<button
				type="button"
				title={translate("Copy branch {{branch}}", { branch: branch })}
				onClick={() => copy(branch)}
				className={cn(
					"hit inline-flex min-w-0 items-center gap-[5px] hover:text-foreground",
					folded ? "shrink-0" : PLACE
				)}
			>
				<Icon size={12} strokeWidth={2} aria-hidden className="shrink-0" />
				<span className={folded ? "sr-only" : "truncate"}>{copyLabel(state, branch)}</span>
			</button>
			<CopyStatus state={state} />
		</>
	);
};

/**
 * The chip for an agent that may run or reach agents itself. Its tooltip
 * counts down the limits, so it reads the clock here: in the header it would
 * render every header, and all it holds, once a second.
 */
const HeldChip = ({
	held,
	folded,
	onClick,
}: {
	held: Permission;
	folded: boolean;
	onClick: () => void;
}) => {
	const now = useNow(1000);
	return (
		<button
			type="button"
			title={limitsLine(held.limits, now)}
			onClick={onClick}
			className="inline-flex h-[22px] shrink-0 items-center gap-[5px] rounded-md border border-track bg-secondary px-[7px] text-[11.5px] whitespace-nowrap text-secondary-foreground hover:bg-accent"
		>
			<Bot aria-hidden size={12} strokeWidth={2} />
			<span className={folded ? "sr-only" : undefined}>{accessChip(held)}</span>
		</button>
	);
};

/** Why the last action from the header failed, for the agent it was on. */
type Failure = { readonly agent: AgentId; readonly text: string };

/** The agent's header: status, title, account and model, context and place. */
export const AgentHeader = ({ agent }: { agent: Agent }) => {
	useI18n();
	const services = useServices();
	const { source } = services;
	const view = useSteadyView();
	const [failure, setFailure] = useState<Failure | null>(null);
	const account = agent.account ? view.tables.account.get(agent.account) : undefined;
	const workspace = view.tables.workspace.get(agent.workspace);
	const observed = agent.control === "observed";
	const location = workspace?.location;
	// A worktree of its own, also one it shares with the agent it's a fork of.
	const PlaceIcon = agent.worktree ? FolderGit2 : Folder;
	const terminalActions = useTerminalActions();
	// The ways into the agent's shell, while its device has terminals.
	const terminals = workspace !== undefined && supportsTerminals(view, workspace.device);
	const models = modelsOf(view, account);
	const moves = movesOf(view, agent);
	const picks = picksModel(agent, models, moves);

	const fail = (text: string) => setFailure({ agent: agent.id, text });
	const run = (what: string, action: () => Promise<ActionResult>) => {
		setFailure(null);
		action().then(
			(result) => {
				const why = failureOf(result);
				if (why) fail(translate("Couldn't {{what}}. {{why}}", { what: what, why: why }));
			},
			(error: unknown) =>
				fail(
					error instanceof Error && error.message
						? translate("Couldn't {{what}}. {{message}}", {
								what: what,
								message: error.message,
							})
						: translate("Couldn't {{what}}.", { what: what })
				)
		);
	};
	const shown = failure?.agent === agent.id ? failure.text : null;
	const startedBy = startedByLine(view, agent);
	const allows = canAllow(agent);
	const held = useHeld(agent);
	// Whether its device keeps reach and control pills, so the menu offers
	// Agent access and Who can reach this agent.
	const device = agentDevice(view, agent);
	const takes = device !== null && takesAgentAccess(view, device);
	const reachers = useReachers(agent).length;
	const controls = useControlChipCount(agent);
	const deletable = deletableAgents(view, [agent.id]).length > 0;
	const [allowing, setAllowing] = useState(false);
	const [reaching, setReaching] = useState(false);
	const [linking, setLinking] = useState(false);
	const [moving, setMoving] = useState(false);
	const [servers, setServers] = useState(false);
	const movable = canMove(view, agent);
	const [portsOpen, setPortsOpen] = useState(false);
	const strip = useRef<HTMLDivElement>(null);
	const changed = useChangedFiles(agent.id);
	const pulls = shownPulls(agent).length;
	const commands = useRunLines(agent.id);
	const runs = commands !== null && commands.takes && commands.lines.length > 0;
	const folded = useFolded(
		strip,
		[observed, allows && held !== undefined].filter(Boolean).length +
			controls +
			Math.min(pulls, 3) +
			// The changed files and Run sit among the labels and take half a chip each.
			(changed > 0 ? 0.5 : 0) +
			(runs ? 0.5 : 0),
		pulls > 0,
		runs
	);
	const kind = agentKind(agent, view.tables.account);
	const mark = agentMark(agent, view.tables.account, view.tables.model_server);
	const accountLabel = account ? accountName(account, view.tables.model_server) : kindName(kind);
	const terminalLine =
		agent.link.state === "down"
			? translate("Ended in a terminal")
			: translate("In a terminal, read only");
	const title = useShownTitle(agent);
	// The agent being renamed, so another agent's header opens on its title.
	const [renaming, setRenaming] = useState<AgentId | null>(null);
	useEffect(() => {
		const take = () => {
			const ask = headerAsks.take(agent.id);
			if (ask?.what === "rename") setRenaming(agent.id);
			if (ask?.what === "move") setMoving(true);
			if (ask?.what === "access") setAllowing(true);
			if (ask?.what === "link") setLinking(true);
		};
		take();
		return headerAsks.watch(agent.id, take);
	}, [agent.id]);
	const rename = (draft: string) => {
		setRenaming(null);
		setFailure(null);
		void renameAgent(renamesOf(services), agent, draft).then((why) => {
			if (why !== null) fail(why);
		});
	};

	return (
		<div className="shrink-0 border-b border-secondary">
			{/* A container, so the PR chips can fold where it's narrow; its width folds the labels. */}
			<div
				ref={strip}
				className={cn(
					"@container/header flex h-10 items-center pr-3 pl-3.5",
					folded.has("model") ? "gap-2" : "gap-2.5"
				)}
			>
				<HeaderActivityDot
					agent={agent}
					onShowRunning={
						workspace && !folded.has("facts") ? () => setPortsOpen(true) : undefined
					}
				/>
				{renaming === agent.id ? (
					<RenameInput
						title={title}
						label={translate("Agent name")}
						onCommit={rename}
						onCancel={() => setRenaming(null)}
						className="h-6 max-w-[420px] text-[13.5px] font-[650]"
					/>
				) : (
					<h1
						title={title}
						onDoubleClick={(e) => {
							if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
							setRenaming(agent.id);
						}}
						// The chips give up their room before it does. In the narrowest
						// pane it gives way to the More menu, as the tab has the name.
						className="min-w-0 shrink truncate @min-[200px]/header:min-w-16 text-[13.5px] font-[650] tracking-[-0.005em] text-foreground-strong"
					>
						{title}
					</h1>
				)}
				<span
					title={folded.has("account") ? accountLabel : undefined}
					className="inline-flex h-[22px] shrink-0 items-center gap-[5px] rounded-md border border-track bg-secondary px-[7px] text-[11.5px] whitespace-nowrap text-terminal"
				>
					<VendorIcon kind={mark} />
					<span className={folded.has("account") ? "sr-only" : undefined}>
						{accountLabel}
					</span>
				</span>
				{(picks || agent.model) && !folded.has("model") ? (
					<ModelPicker
						place="header"
						kind={kind}
						model={agent.model}
						account={account}
						choices={models}
						moves={moves}
						local={localMenu(services, view, workspace?.device)}
						foot={<AgentCliItems agent={agent} />}
						onPick={
							picks
								? (model, to) =>
										run(translate("change the model"), () =>
											pickModel(source, view, agent, model, to)
										)
								: undefined
						}
						queued={queuedModel(agent)}
						switching={switchLook(view, agent)}
						onSwitch={(ask) =>
							run(translate("switch the agent"), () =>
								source.switchAgent(agent.id, ask)
							)
						}
					/>
				) : null}
				{/* One line of chips, the ones that say the most first. One that doesn't
				    fit wraps out of sight, so none shows cut in half. The empty start
				    lets the first one wrap as well. A long title leaves the PR its room. */}
				<div
					data-drops=""
					className={cn(
						"flex h-6 min-w-0 shrink-[20] flex-wrap items-center gap-x-2.5 overflow-hidden before:-mr-2.5 before:h-6 before:w-0",
						pulls === 1 && "@min-[300px]/header:min-w-[104px]",
						pulls > 1 && "@min-[360px]/header:min-w-[140px]"
					)}
				>
					<PullChips agent={agent} onRun={run} onLink={() => setLinking(true)} />
					<HeaderRunChipFor agent={agent.id} />
					<SkillsRestartChip agent={agent.id} />
					<LeaseChips agent={agent.id} />
					<ControlChips
						agent={agent}
						folded={folded.has("account")}
						onReachers={takes ? () => setReaching(true) : undefined}
					/>
					{allows && held ? (
						<HeldChip
							held={held}
							folded={folded.has("account")}
							onClick={() => setAllowing(true)}
						/>
					) : null}
					{observed ? (
						<span className="inline-flex h-6 shrink-0 items-center">
							<span className="inline-flex h-[22px] items-center rounded-md border border-dashed border-input px-[7px] text-[11.5px] whitespace-nowrap text-muted-foreground">
								{terminalLine}
							</span>
						</span>
					) : null}
				</div>
				<LinkPullPopover
					agent={agent}
					open={linking}
					onOpenChange={setLinking}
					anchor={strip}
				/>

				<div
					className={cn(
						"ml-auto flex shrink-0 items-center text-[11.5px] whitespace-nowrap text-muted-foreground",
						folded.has("folder") ? "gap-2" : "gap-3"
					)}
				>
					{agent.context && !folded.has("facts") ? (
						<>
							<ContextMeter
								agent={agent.id}
								context={agent.context}
								compactsAt={agentCompactsAt(view, agent)}
								folded={folded.has("context")}
							/>
							{folded.has("model") ? null : (
								<span aria-hidden className="h-4 w-px shrink-0 bg-border" />
							)}
						</>
					) : null}
					{workspace && !folded.has("facts") ? (
						<WorkspacePorts
							agent={agent}
							workspace={workspace}
							open={portsOpen}
							onOpenChange={setPortsOpen}
							folded={folded.has("device")}
						/>
					) : null}
					{location && !folded.has("places") ? (
						<span
							className={cn(
								"inline-flex min-w-0 items-center gap-[5px]",
								folded.has("folder") ? "shrink-0" : PLACE
							)}
							title={
								agent.worktree
									? translate("{{path}}, a worktree of {{repo}}", {
											path: location.path,
											repo: agent.worktree.repo,
										})
									: location.path
							}
						>
							<PlaceIcon size={12} strokeWidth={2} aria-hidden className="shrink-0" />
							<span className={folded.has("folder") ? "sr-only" : "truncate"}>
								{nameOf(location.path)}
							</span>
						</span>
					) : null}
					{changed > 0 && !folded.has("facts") ? (
						<ChangesChip
							agent={agent.id}
							files={changed}
							folded={folded.has("branch")}
						/>
					) : null}
					{agent.branch && !folded.has("places") ? (
						<BranchChip
							key={agent.id}
							branch={agent.branch}
							folded={folded.has("branch")}
						/>
					) : null}
					{runs && !folded.has("places") ? (
						<RunButton
							agent={agent.id}
							kept={commands}
							folded={folded.has("openIn")}
							onFail={fail}
						/>
					) : null}
					{workspace && !folded.has("places") ? (
						<OpenInButton
							workspace={workspace.id}
							agent={agent.id}
							onFail={fail}
							labelClassName={folded.has("openIn") ? "sr-only" : undefined}
							terminal={terminals ? agent.id : undefined}
						/>
					) : null}
				</div>
				<AgentMenu
					agent={agent}
					onChanges={() => panesOf(services).openChanges(agent.id)}
					onTerminal={
						terminals ? () => terminalActions.openAgentShell(agent.id) : undefined
					}
					commands={commands}
					commandsFolded={folded.has("places")}
					onEnd={() => run(translate("stop the agent"), () => source.stopAgent(agent.id))}
					onAllow={allows ? () => setAllowing(true) : undefined}
					allowed={held !== undefined}
					access={takes ? reachWord(held) : undefined}
					onReachers={takes ? () => setReaching(true) : undefined}
					reachers={reachers}
					onLink={pulls === 0 ? () => setLinking(true) : undefined}
					onMove={movable ? () => setMoving(true) : undefined}
					moveOff={movable ? moveBlocked(view, agent) : null}
					onServers={() => setServers(true)}
					onFail={fail}
					onDelete={
						deletable
							? () => {
									setFailure(null);
									void confirmAndDelete(services, [agent]).then((failures) => {
										if (failures.length > 0) fail(failures.join(" "));
									});
								}
							: undefined
					}
				/>
				{allows ? (
					<AccessSheet
						holder={agentHolder(view, agent)}
						open={allowing}
						onOpenChange={setAllowing}
					/>
				) : null}
				{takes ? (
					<ReachersSheet agent={agent} open={reaching} onOpenChange={setReaching} />
				) : null}
				{movable ? (
					<MoveDialog agent={agent} open={moving} onOpenChange={setMoving} />
				) : null}
				<McpDialog agent={agent} open={servers} onOpenChange={setServers} />
			</div>
			{startedBy ? (
				<CutText
					text={startedBy}
					className="pr-3 pb-2 pl-3.5 text-[11.5px] text-muted-foreground low:hidden"
				/>
			) : null}
			<MovedFrom agent={agent} />
			<Automations agent={agent} />
			{shown ? (
				<div className="flex items-start gap-2 pr-3 pb-2 pl-3.5">
					<p role="alert" className="min-w-0 flex-1 text-[11.5px] text-status-error-text">
						{shown}
					</p>
					<button
						type="button"
						aria-label={translate("Dismiss")}
						onClick={() => setFailure(null)}
						className="hit grid size-[18px] shrink-0 cursor-pointer place-items-center rounded-[5px] text-muted-foreground hover:bg-border hover:text-foreground"
					>
						<X aria-hidden size={11} strokeWidth={2.4} />
					</button>
				</div>
			) : null}
		</div>
	);
};
