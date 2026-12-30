// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Everything you can do with one agent, in one order: what it's called, the
// sentence a menu shows under it, its key, and how to run it. The command
// palette draws from this list, and the header's and the sidebar's menus
// can. A menu keeps the groups apart and draws `choices` as a submenu; the
// palette gives each choice a line of its own.
//
// The agent's pane may be out of sight, so what happens in a pane shows it
// first. What the inbox does with an agent it does with its lead, so those
// name the lead. An action that can't run now is left out, or says why in
// `off` where a menu is better off showing it.

import { headerAsks, type HeaderAsk } from "@/agent-view/header-asks";
import { conversationText, copyWhenReady } from "@/agent-view/export-conversation";
import type { EditorOpening } from "@/agent-view/open-in";
import { askRewind } from "@/agent-view/rewind-dialog";
import { confirmAndDelete } from "@/app/delete-agents";
import { forkAgent } from "@/app/fork-agent";
import { openAgent } from "@/app/open-agent";
import type { Services } from "@/app/services";
import { changesAsks } from "@/changes/open";
import { panesOf } from "@/layout/panes";
import { SHORTCUTS, type Shortcut } from "@/layout/shortcuts";
import { writeClipboardText } from "@/native/clipboard";
import { pickMode } from "@/settings/auto-consent";
import { runChoice } from "@/sidebar/commands";
import { noticesOf } from "@/sidebar/notices";
import { prefsOf } from "@/sidebar/prefs";
import { snoozeChoices } from "@/sidebar/snooze-choices";
import { openAgentShell } from "@/terminal/actions";
import { goToFile } from "@/viewer/go-to-file-store";
import { takesAgentAccess } from "@maxhq/shared/agent-access/grant";
import { viewNames } from "@maxhq/shared/agent-view/agent-tools";
import { failureOf } from "@maxhq/shared/data/failure";
import {
	canEnd,
	currentModel,
	moveModels,
	permissionChoices,
	picksModel,
	runningMode,
	STOP_AGENT,
} from "@maxhq/shared/agent-view/controls";
import { FORK_WORDS } from "@maxhq/shared/agent-view/fork";
import { canMove, moveBlocked } from "@maxhq/shared/agent-view/move-agent";
import { REWIND_WORDS } from "@maxhq/shared/agent-view/rewind";
import { keepsSwitch, pickModel, turnRuns } from "@maxhq/shared/agent-view/switching";
import type { Agent, Timestamp, TurnId } from "@maxhq/shared/bindings";
import { canStop, turnOf } from "@maxhq/shared/composer/send";
import type { ActionResult } from "@maxhq/shared/data/source";
import { agentTerms } from "@maxhq/shared/changes/pull-offer";
import { t } from "@maxhq/shared/i18n";
import { shownPulls } from "@maxhq/shared/pulls/links";
import { agentKind } from "@maxhq/shared/status/agent-kind";
import { accountName } from "@maxhq/shared/status/usage";
import { supportsTerminals } from "@maxhq/shared/terminal/select";
import { deletableAgents } from "@maxhq/shared/ui/delete-agents";
import { showFailure } from "@maxhq/shared/ui/inbox-notice";
import { agentCopies } from "@maxhq/shared/view/copy-agent";
import { inboxMenu, inboxTargets } from "@maxhq/shared/view/inbox-actions";
import type { ViewState } from "@maxhq/shared/view/replica";
import { modelsOf, movesOf } from "@maxhq/shared/view/select";

/** The parts of a menu, in order: its work, its turn, the inbox, the agent itself, copies and its end. */
export const ACTION_GROUPS = ["work", "turn", "inbox", "agent", "copy", "end"] as const;

export type ActionGroup = (typeof ACTION_GROUPS)[number];

/** One of an action's choices, such as a model or a time to snooze until. */
export type AgentChoice = {
	readonly id: string;
	readonly label: string;
	/** What sets it apart, such as the account a model runs on. */
	readonly detail?: string;
	/** Whether it's what the agent has now. */
	readonly current?: boolean;
	readonly run: () => void;
};

/** One thing to do with an agent. It has `run`, or `choices` that each have their own. */
export type AgentAction = {
	readonly id: string;
	readonly group: ActionGroup;
	readonly label: string;
	/** One sentence on what it does, for under its label. */
	readonly detail: string;
	/** The title of the agent it acts on, which is the lead for the inbox's. */
	readonly on: string;
	readonly shortcut?: Shortcut;
	/** Other words to find it by. */
	readonly terms?: readonly string[];
	/** Why it can't run now, for a menu to show it turned off. */
	readonly off?: string;
	/** Whether it ends or removes the agent, which a menu sets apart. */
	readonly danger?: boolean;
} & (
	| { readonly run: () => void; readonly choices?: undefined }
	| { readonly choices: readonly AgentChoice[]; readonly run?: undefined }
);

/** What the list is worked out from, besides the window's own state. */
export type ActionContext = {
	readonly view: ViewState;
	readonly now: Timestamp;
	readonly agent: Agent;
	/** The newest turn of its that can be forked after, if any. */
	readonly forkTurn: TurnId | null;
	/** The turn your last message to it started, while it can go back there. */
	readonly rewindTurn: TurnId | null;
	/** The editor its folder opens in, when one can open it. */
	readonly editor: EditorOpening | null;
};

/** What you can do with the agent now, in a menu's order. */
export const agentActions = (services: Services, context: ActionContext): AgentAction[] => {
	const { view, now, agent, forkTurn, rewindTurn, editor } = context;
	const { source } = services;
	const { id } = agent;
	const on = agent.title;
	const workspace = view.tables.workspace.get(agent.workspace);
	const device = workspace?.device;
	const account = agent.account ? view.tables.account.get(agent.account) : undefined;
	const terms = agentTerms(view, id);
	const linked = shownPulls(agent).length > 0;
	const copies = agentCopies(view, agent);

	const fail = (text: string) => showFailure(noticesOf(services), text);
	const call = (made: Promise<ActionResult>) =>
		void made.then(
			(result) => {
				const why = failureOf(result);
				if (why !== null) fail(why);
			},
			(error: unknown) => fail(error instanceof Error ? error.message : String(error))
		);
	const copy = (text: string) =>
		void writeClipboardText(text).catch(() => fail(t("Couldn't copy it.")));
	const inHeader = (what: HeaderAsk) => () => {
		openAgent(services, id);
		headerAsks.ask(id, what);
	};
	const inChanges = (what: "commit" | "pull" | null) => () => {
		openAgent(services, id);
		panesOf(services).openChanges(id);
		if (what !== null) changesAsks.ask(id, what);
	};

	const list: (AgentAction | false | null | undefined)[] = [
		{
			id: "changes",
			group: "work",
			label: t("Show changes"),
			detail: t("The files it changed, each with its diff."),
			on,
			shortcut: SHORTCUTS.changes,
			terms: [t("Diff")],
			run: inChanges(null),
		},
		{
			id: "file",
			group: "work",
			label: t("Go to a file"),
			detail: t("Any file in its folder, by name."),
			on,
			run: () => goToFile(services, id),
		},
		workspace && {
			id: "commit",
			group: "work",
			label: t("Commit its changes"),
			detail: t("Pick the files and write the message."),
			on,
			run: inChanges("commit"),
		},
		workspace &&
			terms !== null &&
			!linked && {
				id: "open-pull",
				group: "work",
				label: t("Open {{short}}", { short: terms.short }),
				detail: t("Push its branch and write the title and text."),
				on,
				terms: [t("Push"), t("Pull request")],
				run: inChanges("pull"),
			},
		device !== undefined &&
			supportsTerminals(view, device) && {
				id: "terminal",
				group: "work",
				label: t("Open terminal"),
				detail: t("Work by hand where the agent works."),
				on,
				shortcut: SHORTCUTS.terminal,
				run: () => {
					openAgent(services, id);
					void openAgentShell(services, id);
				},
			},
		editor && {
			id: "editor",
			group: "work",
			label: t("Open in {{label}}", { label: editor.label }),
			detail: t("Opens its folder there."),
			on,
			run: editor.open,
		},
		agent.control === "held" &&
			canStop(turnOf(agent.activity)) && {
				id: "stop",
				group: "turn",
				label: t("Stop the agent's turn"),
				detail: t("What it did so far stays, and it waits for you."),
				on,
				shortcut: SHORTCUTS.stop,
				terms: [t("Interrupt")],
				run: () => call(source.interrupt(id)),
			},
		agent.control === "held" &&
			agent.parent === null &&
			agent.permission && {
				id: "mode",
				group: "turn",
				label: t("Change the permission mode"),
				detail: t("What it may do without asking you."),
				on,
				choices: permissionChoices(agent.vendor, account?.acp)
					.filter(({ offered }) => offered)
					.map(({ mode, label, detail }) => ({
						id: mode,
						label,
						detail,
						current: mode === runningMode(agent.permission!),
						run: () =>
							pickMode(services, mode, () => call(source.setPermission(id, mode))),
					})),
			},
		modelAction(services, context, call),
		forkTurn !== null && {
			id: "fork",
			group: "turn",
			label: FORK_WORDS.label,
			detail: t("A new agent that knows the conversation so far."),
			on,
			run: () => {
				// A refusal shows in its conversation.
				openAgent(services, id);
				void forkAgent(services, id, forkTurn);
			},
		},
		rewindTurn !== null && {
			id: "rewind",
			group: "turn",
			label: REWIND_WORDS.lastMessage,
			detail: t("Takes the agent back to before it."),
			on,
			terms: [REWIND_WORDS.label],
			run: () => {
				openAgent(services, id);
				askRewind(services, id, rewindTurn);
			},
		},
		...inboxActions(services, view, agent, now),
		{
			id: "rename",
			group: "agent",
			label: t("Rename"),
			detail: t("Gives it a name of your own."),
			on,
			run: inHeader("rename"),
		},
		canMove(view, agent) && {
			id: "move",
			group: "agent",
			label: t("Move to…"),
			detail: t("Go on in a new agent on another device, from a summary."),
			on,
			off: moveBlocked(view, agent) ?? undefined,
			run: inHeader("move"),
		},
		workspace &&
			!linked && {
				id: "link-pull",
				group: "agent",
				label: terms?.short === "MR" ? t("Link a merge request") : t("Link a pull request"),
				detail: t("Show its state and checks here."),
				on,
				run: inHeader("link"),
			},
		device !== undefined &&
			takesAgentAccess(view, device) && {
				id: "access",
				group: "agent",
				label: t("Agent access"),
				detail: t("Which agents and devices it reaches, and what it may do there."),
				on,
				run: inHeader("access"),
			},
		{
			id: "copy-markdown",
			group: "copy",
			label: t("Copy as Markdown"),
			detail: t("Copies the whole conversation to the clipboard."),
			on,
			terms: [t("Export")],
			run: () =>
				void copyWhenReady(
					conversationText(
						source,
						agent,
						viewNames(view),
						agentKind(agent, view.tables.account)
					)
				).then((result) => {
					if (!result.ok) fail(result.reason);
				}),
		},
		copies.length > 0 && {
			id: "copy",
			group: "copy",
			label: t("Copy"),
			detail: t("Its folder, branch or ID."),
			on,
			choices: copies.map(({ label, text }) => ({
				id: label,
				label,
				detail: text,
				run: () => copy(text),
			})),
		},
		canEnd(agent) && {
			id: "end",
			group: "end",
			label: STOP_AGENT.label,
			detail: STOP_AGENT.detail,
			on,
			danger: true,
			run: () => call(source.stopAgent(id)),
		},
		deletableAgents(view, [id]).length > 0 && {
			id: "delete",
			group: "end",
			label: t("Delete agent"),
			detail: t("Stops it and removes it from MaxHQ. Its folder stays."),
			on,
			danger: true,
			run: () =>
				void confirmAndDelete(services, [agent]).then((failures) => {
					if (failures.length > 0) fail(failures.join(" "));
				}),
		},
	];
	const shown = list.filter((action): action is AgentAction => !!action);
	return ACTION_GROUPS.flatMap((group) => shown.filter((action) => action.group === group));
};

// The models its account has, and the ones of the accounts it can move to.
const modelAction = (
	services: Services,
	{ view, agent }: ActionContext,
	call: (made: Promise<ActionResult>) => void
): AgentAction | null => {
	const account = agent.account ? view.tables.account.get(agent.account) : undefined;
	const models = modelsOf(view, account);
	const moves = movesOf(view, agent);
	if (!account || !picksModel(agent, models, moves)) return null;
	const own = currentModel(agent.model, models);
	return {
		id: "model",
		group: "turn",
		label: t("Change the model"),
		detail:
			keepsSwitch(view, agent) && turnRuns(agent)
				? t("After this turn")
				: t("The next message runs on it."),
		on: agent.title,
		choices: [
			...models.map(({ id, label }) => ({
				id,
				label,
				current: id === own,
				run: () => call(pickModel(services.source, view, agent, id)),
			})),
			...moves.flatMap((move) =>
				moveModels(move).map(({ id, label }) => ({
					id: `${move.account.id}:${id}`,
					label,
					detail: accountName(move.account, view.tables.model_server),
					run: () => call(pickModel(services.source, view, agent, id, move.account.id)),
				}))
			),
		],
	};
};

// Settle, snooze and pin, which move a sub-agent's lead.
const inboxActions = (
	services: Services,
	view: ViewState,
	agent: Agent,
	now: Timestamp
): (AgentAction | false | null)[] => {
	const lead = view.tables.agent.get(agent.parent ?? agent.id);
	if (!lead) return [];
	const menu = inboxMenu(view, inboxTargets(view, [lead.id]), now);
	const { settle, pin, wake } = menu;
	const { snoozePresets } = prefsOf(services).getState();
	const snoozes = snoozeChoices(services, menu, snoozePresets, now);
	const on = lead.title;
	return [
		settle && {
			id: "settle",
			group: "inbox",
			label: settle.label,
			detail: t("Moves it to Settled, out of the way."),
			on,
			shortcut: settle.steps[0]?.change.change === "settle" ? SHORTCUTS.settle : undefined,
			run: () => runChoice(services, settle),
		},
		wake && {
			id: "wake",
			group: "inbox",
			label: wake.label,
			detail: t("Brings it back now."),
			on,
			run: () => runChoice(services, wake),
		},
		snoozes && {
			id: "snooze",
			group: "inbox",
			label: t("Snooze"),
			detail: t("Hides it until a time you pick."),
			on,
			choices: [...snoozes.times, snoozes.custom],
		},
		pin && {
			id: "pin",
			group: "inbox",
			label: pin.label,
			detail: t("Keeps it at the top of the sidebar."),
			on,
			shortcut: SHORTCUTS.pin,
			run: () => runChoice(services, pin),
		},
	];
};
