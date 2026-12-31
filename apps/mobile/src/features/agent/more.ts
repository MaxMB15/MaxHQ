// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The More button on an agent's screen: the page its sheet shows, the pages
// its Permission, Model and Copy and export open in place, the levels its
// Effort dialog lists, and the small dialog its Rename opens on the agent's
// name. The page puts the everyday actions in tiles and the rest in groups,
// with what the agent runs now beside Permission, Model and Effort. The
// pages list what the desktop's pickers and header menu list. Save sends
// the name through the shared renames, as the desktop's field does, and
// Cancel closes it with nothing sent. Everything here is plain data, so the
// pages can be tested without drawing them.

import { t } from "@maxhq/shared/i18n";

import { createStore, type StoreApi } from "zustand/vanilla";

import { failureOf } from "@maxhq/shared/agent-view/answer";
import {
	canEnd,
	currentModel,
	modelLabel,
	moveModels,
	NOT_OFFERED,
	permissionChoices,
	permissionLabel,
	permissionNote,
	picksModel,
	runningMode,
	sessionIdName,
	STOP_AGENT,
} from "@maxhq/shared/agent-view/controls";
import {
	canSetEffort,
	type EffortChoice,
	effortChoices,
	effortLabel,
	effortLevel,
	effortShown,
} from "@maxhq/shared/agent-view/effort";
import { canMove } from "@maxhq/shared/agent-view/move-agent";
import { type RouteLook, routeLook } from "@maxhq/shared/agent-view/route";
import { queuedModel, type SwitchLook, switchLook } from "@maxhq/shared/agent-view/switching";
import type {
	Account,
	AccountId,
	Agent,
	AgentPermission,
	DeviceId,
	PermissionMode,
	SwitchAsk,
	Timestamp,
} from "@maxhq/shared/bindings";
import { filesText } from "@maxhq/shared/changes/look";
import type { CommandOffers } from "@maxhq/shared/composer/commands";
import { attempt } from "@maxhq/shared/composer/send";
import type { ActionResult } from "@maxhq/shared/data/source";
import { type CliRow, newerCli, oldCliNote } from "@maxhq/shared/fleet/clis";
import { shownPulls } from "@maxhq/shared/pulls/links";
import { type AutoConsent, whenModeAllowed } from "@maxhq/shared/settings/auto-mode";
import { needsSwitch } from "@maxhq/shared/settings/phones";
import { agentLook, agentStatusText } from "@maxhq/shared/status/activity";
import { accountName } from "@maxhq/shared/status/usage";
import { deletableAgents } from "@maxhq/shared/ui/delete-agents";
import { type Renames, renameAgent, shownTitle } from "@maxhq/shared/ui/rename-agent";
import type { ViewState } from "@maxhq/shared/view/replica";
import { deviceName, type Move, modelsOf, movesOf } from "@maxhq/shared/view/select";

import type { Choice, SheetIcon, SheetPage } from "../../ui/choose";
import { hasCommands, runningNames } from "./commands";
import { chipLook, showsLimits } from "./limits";
import { openPortCount, showsPorts } from "./running";
import { hasSubAgents, subAgentCount } from "./sub-agents";
import { tc } from "../macs/wording";
import { NEEDS_SWITCH } from "../phone/switch-line";
import { agentForge } from "../pulls/pulls";

/** What the More sheet can offer. */
export type MoreChoice =
	| "find"
	| "prompts"
	| "rename"
	| "permission"
	| "model"
	| "effort"
	| "link"
	| "details"
	| "changes"
	| "commands"
	| "subAgents"
	| "running"
	| "usage"
	| "copyOut"
	| "access"
	| "move"
	| "stop"
	| "delete";

/** Each choice as the sheet names it. */
export const MORE_LABEL: Record<MoreChoice, string> = {
	find: "Find",
	prompts: "Your prompts",
	rename: "Rename",
	permission: "Permission",
	model: "Model",
	effort: "Effort",
	link: "Link a pull request",
	details: "Details",
	changes: "Changes",
	commands: "Commands",
	subAgents: "Sub-agents",
	running: "Ports and processes",
	usage: "Memory and CPU",
	// It opens a page in place, which its chevron says, so no ellipsis.
	copyOut: "Copy and export",
	access: "Agent access",
	move: "Move to…",
	stop: STOP_AGENT.label,
	delete: "Delete agent",
};

/** Each choice's icon, as the desktop's menus draw them. */
export const MORE_ICON: Record<MoreChoice, SheetIcon> = {
	find: "find",
	prompts: "prompts",
	rename: "rename",
	permission: "permission",
	model: "model",
	effort: "effort",
	link: "link",
	details: "details",
	changes: "changes",
	commands: "run",
	subAgents: "subAgents",
	running: "running",
	usage: "usage",
	copyOut: "share",
	access: "access",
	move: "move",
	stop: "stop",
	delete: "delete",
};

/**
 * The More sheet's choices: Find, Your prompts and Rename for every agent,
 * Permission, Model and Effort where the desktop's composer can change them,
 * Link a pull request while none is linked, Details, which the header's
 * second line also opens and holds the rest of the desktop's header,
 * Changes, the files that changed in its checkout, Commands once its
 * project keeps some on its device, Sub-agents for a lead that has some, Ports and processes once its folder
 * is known, Memory and CPU for a lead MaxHQ holds on a device that
 * measures it, Copy and export, Agent access, which shows what it reaches
 * and who reaches it, Move for one that can move, Stop agent while MaxHQ
 * can end its process, and Delete for one MaxHQ holds. `morePage` only
 * arranges these.
 */
export const moreChoices = (view: ViewState, agent: Agent): MoreChoice[] => {
	const account = agent.account ? view.tables.account.get(agent.account) : undefined;
	const choices: MoreChoice[] = ["find", "prompts", "rename"];
	// A sub-agent runs in its lead's mode.
	if (agent.parent === null && agent.permission) choices.push("permission");
	if (picksModel(agent, modelsOf(view, account), movesOf(view, agent))) choices.push("model");
	if (account && canSetEffort(view, agent, account.device, modelsOf(view, account)))
		choices.push("effort");
	if (shownPulls(agent).length === 0) choices.push("link");
	choices.push("details", "changes");
	if (hasCommands(view, agent.id)) choices.push("commands");
	if (hasSubAgents(view, agent.id)) choices.push("subAgents");
	if (showsPorts(view, agent)) choices.push("running");
	if (showsLimits(view, agent)) choices.push("usage");
	choices.push("copyOut");
	choices.push("access");
	if (canMove(view, agent)) choices.push("move");
	if (canEnd(agent)) choices.push("stop");
	if (deletableAgents(view, [agent.id]).length > 0) choices.push("delete");
	return choices;
};

/**
 * The controls the composer's slash commands may open in the agent's own
 * command's place: the pages More offers for it, so `/model` shows only
 * where the Model page would, and New agent always.
 */
export const commandOffers = (view: ViewState, agent: Agent): CommandOffers => {
	const choices = moreChoices(view, agent);
	return {
		model: choices.includes("model"),
		effort: choices.includes("effort"),
		permission: choices.includes("permission"),
		newAgent: true,
	};
};

/** What a choice on the More page does: runs once the sheet has closed, or opens a page in place. */
export type MorePick = { readonly pick: () => void } | { readonly page: () => SheetPage };

// The four everyday actions sit in tiles over the groups; the tile has room
// for a word less.
const TILES: readonly MoreChoice[] = ["find", "prompts", "rename", "details"];
const TILE_LABEL: Partial<Record<MoreChoice, string>> = { prompts: "Prompts" };

// The groups under the tiles: what the agent runs, what it holds, where its
// conversation goes, and the two that end it.
const GROUPS: readonly (readonly MoreChoice[])[] = [
	["permission", "model", "effort"],
	["changes", "commands", "subAgents", "running", "usage", "access"],
	["link", "copyOut", "move"],
	["stop", "delete"],
];

/** Every choice has a place on the page; a test holds this. */
export const MORE_PLACES: readonly MoreChoice[] = [...TILES, ...GROUPS.flat()];

/**
 * What a row shows on its right: the mode, model and level the agent runs
 * at, how many files changed, as `files` counts them, the commands that run
 * in its folder, how many sub-agents it has and ports it opened, and the memory its chip shows. Apart from the
 * files these are the counts the view already holds; the rest show nothing.
 */
const moreValue = (
	view: ViewState,
	agent: Agent,
	choice: MoreChoice,
	files: number
): Pick<Choice, "value" | "count"> => {
	const account = agent.account ? view.tables.account.get(agent.account) : undefined;
	switch (choice) {
		case "permission":
			return agent.permission
				? { value: permissionLabel(runningMode(agent.permission)) }
				: {};
		case "model":
			return { value: modelLabel(agent.model, modelsOf(view, account)) };
		case "effort": {
			const level = effortShown(agent.effort ?? null, agent.model, modelsOf(view, account));
			return level ? { value: level } : {};
		}
		case "changes":
			return files > 0 ? { value: filesText(files) } : {};
		case "commands": {
			const names = runningNames(view, agent.id);
			return names === "" ? {} : { value: names };
		}
		case "subAgents":
			return { count: subAgentCount(view, agent.id) };
		case "running": {
			const count = openPortCount(view, agent.id);
			return count > 0 ? { value: t("{{count}} ports", { count }) } : {};
		}
		case "usage": {
			const chip = chipLook(agent.usage);
			return chip ? { value: chip.text } : {};
		}
		default:
			return {};
	}
};

/**
 * The More sheet's page for `agent` under its shown `title`: the agent's
 * dot, what it's doing, its model and its device on the line under the
 * title, the tiles, then the groups, each with the choices `moreChoices`
 * offers. `picks` says what each one does, and `files` how many files
 * changed, or 0 until that's read.
 */
export const morePage = (
	view: ViewState,
	agent: Agent,
	title: string,
	picks: Record<MoreChoice, MorePick>,
	now: Timestamp,
	files = 0
): SheetPage => {
	const offered = new Set(moreChoices(view, agent));
	const account = agent.account ? view.tables.account.get(agent.account) : undefined;
	const workspace = view.tables.workspace.get(agent.workspace);
	// An agent in a GitLab project links a merge request, in GitLab's words.
	const labelOf = (what: MoreChoice): string =>
		what === "link" && agentForge(view, agent) === "gitlab"
			? "Link a merge request"
			: MORE_LABEL[what];
	const choice = (what: MoreChoice, label: string): Choice => ({
		label: t(label),
		icon: MORE_ICON[what],
		destructive: what === "stop" || what === "delete",
		...moreValue(view, agent, what, files),
		...picks[what],
	});
	return {
		title,
		subtitle: [
			agentStatusText(agent, now),
			...(agent.model ? [modelLabel(agent.model, modelsOf(view, account))] : []),
			...(workspace ? [deviceName(view, workspace.device)] : []),
		].join(" · "),
		status: agentLook(agent, now),
		tiles: TILES.filter((what) => offered.has(what)).map((what) =>
			choice(what, TILE_LABEL[what] ?? MORE_LABEL[what])
		),
		sections: GROUPS.map((group) => ({
			choices: group
				.filter((what) => offered.has(what))
				.map((what) => choice(what, labelOf(what))),
		})).filter((section) => section.choices.length > 0),
	};
};

/** What Copy and export offers. */
export type CopyOut = "session" | "file" | "copy";

/**
 * The Copy and export page, as the desktop's header menu offers it: Copy
 * the ID the CLI resumes the session by, when it has one, which the line
 * under the title shows, then Export as Markdown and Copy as Markdown.
 */
export const copyOutSheet = (agent: Agent, pick: (what: CopyOut) => void): SheetPage => {
	const id = agent.vendor_session_id;
	return {
		title: t("Copy and export"),
		...(id ? { subtitle: id } : {}),
		sections: [
			{
				choices: [
					...(id
						? [
								{
									label: t("Copy {{sessionIdName}}", {
										sessionIdName: sessionIdName(agent),
									}),
									icon: "copy" as const,
									pick: () => pick("session"),
								},
							]
						: []),
					{ label: t("Export as Markdown…"), icon: "export", pick: () => pick("file") },
					{ label: t("Copy as Markdown"), icon: "copy", pick: () => pick("copy") },
				],
			},
		],
	};
};

/** The line that says where to turn the switch on. */
const SWITCH_LINE =
	"To pick Auto or Full access from the phone, turn on Let this phone do everything for this device in the Mac's Settings, under Phones.";

/**
 * The permission page: the modes the desktop's picker lists, each with
 * what it does on its second line, and the one the agent runs in checked.
 * A mode its CLI can't run in is grayed out and says so in place of that
 * line. Unless the agent's device `lets` this phone do everything, Auto and
 * Full access are grayed out too, since that device refuses them, and the
 * footer says where to turn the switch on.
 */
export const permissionSheet = (
	view: ViewState,
	agent: Agent,
	permission: AgentPermission,
	pick: (mode: PermissionMode) => void,
	lets = true
): SheetPage => {
	const running = runningMode(permission);
	const acp = agent.account ? view.tables.account.get(agent.account)?.acp : undefined;
	const choices = permissionChoices(agent.vendor, acp).map((choice) => ({
		...choice,
		reason: !choice.offered
			? NOT_OFFERED
			: !lets && needsSwitch(choice.mode)
				? NEEDS_SWITCH
				: null,
	}));
	const held = choices.some((m) => m.reason === NEEDS_SWITCH);
	return {
		title: t("Permission mode"),
		subtitle:
			permissionNote(permission) ??
			t("Runs as {{mode}}.", { mode: permissionLabel(running) }),
		sections: [
			{
				choices: choices.map(({ mode, label, detail, reason }) => ({
					label,
					...(reason === NOT_OFFERED ? {} : { detail }),
					...(reason ? { note: t(reason) } : {}),
					checked: mode === running,
					disabled: reason !== null,
					// The mode it runs in is the one picked already.
					pick: mode === running ? () => {} : () => pick(mode),
				})),
			},
		],
		...(held ? { footer: tc(SWITCH_LINE) } : {}),
	};
};

/**
 * What picking a mode in the permission page does: `set` switches to it,
 * and Auto runs `ask` first, until you confirm it once on this phone.
 */
export const pickPermission =
	(consent: AutoConsent, ask: (yes: () => void) => void, set: (mode: PermissionMode) => void) =>
	(mode: PermissionMode): void =>
		whenModeAllowed(mode, consent, ask, () => set(mode));

/** What you can do about a queued switch, as choices of a sheet. */
const switchChoices = (
	look: Pick<SwitchLook, "actions">,
	ask: (ask: SwitchAsk) => void
): Choice[] =>
	look.actions.map((action) => ({
		label: action.label,
		detail: action.detail,
		pick: () => ask(action.ask),
	}));

/** The page the queued switch's pill opens: make it now, or take it back. */
export const switchSheet = (look: SwitchLook, ask: (ask: SwitchAsk) => void): SheetPage => ({
	title: look.text,
	...(look.failure === null ? {} : { subtitle: look.failure }),
	sections: [{ choices: switchChoices(look, ask) }],
});

/** What the model page can do about the CLI that lists the models. */
export type CliActs = {
	/** Whether the Mac lets this phone update it. */
	readonly lets: boolean;
	readonly update: (row: CliRow) => void;
	/** Opens the CLIs page, which says how to update one MaxHQ can't. */
	readonly open: (device: DeviceId) => void;
	/** Restarts the agent's CLI on the installed version, now or as `ask` has its switch do. */
	readonly restart: (ask: SwitchAsk | null) => void;
};

/**
 * What the model page says about the CLI: that a newer one is out, which
 * may bring the model you miss, and that the agent's own is older than the
 * one installed. Nothing while both are current.
 */
const cliChoices = (
	view: ViewState,
	agent: Agent,
	account: Account | undefined,
	acts: CliActs
): Choice[] => {
	const newer = account ? newerCli(view, account, agent.workspace) : null;
	const old = oldCliNote(view, agent);
	const choices: Choice[] = [];
	if (newer) {
		const { row, text } = newer;
		const updating = row.status.tone === "busy";
		choices.push(
			row.canUpdate || updating
				? {
						label: t("Update {{label}}", { label: row.label }),
						detail: updating ? row.status.text : text,
						disabled: updating || !acts.lets,
						...(acts.lets ? {} : { note: t(NEEDS_SWITCH) }),
						pick: () => acts.update(row),
					}
				: {
						label: t("See how to update"),
						detail: text,
						pick: () => acts.open(row.device),
					}
		);
	}
	if (old) {
		const { label, off, ask } = old.restart;
		choices.push({
			label,
			detail: off ? `${old.text} ${off}` : old.text,
			disabled: off !== null,
			pick: () => acts.restart(ask),
		});
	}
	return choices;
};

// A section has one line over it, so what the agent does next joins its step.
const routeTitle = ({ title, note }: RouteLook): string =>
	note === null ? title : `${title}. ${note}`;

/**
 * The model page: the models the agent's account can run, with the one it
 * runs checked and the default marked, then the accounts it can move to in
 * a group of their own. Each of those opens its models in place. A model
 * picked for when the turn ends is marked, with what you can do about it in
 * a group of its own first, or else where the agent stands on its priority
 * list. Last, what there is to say about the CLI that
 * lists the models.
 */
export const modelSheet = (
	view: ViewState,
	agent: Agent,
	pick: (model: string, account?: AccountId) => void,
	ask: (ask: SwitchAsk) => void,
	acts: CliActs
): SheetPage => {
	const account = agent.account ? view.tables.account.get(agent.account) : undefined;
	const models = modelsOf(view, account);
	const current = currentModel(agent.model, models);
	const runs = modelLabel(agent.model, models);
	const moves = movesOf(view, agent);
	const queued = queuedModel(agent);
	const own = queued?.account === null ? queued : null;
	const switching = switchLook(view, agent);
	const route = routeLook(view, agent, Date.now());
	const cli = cliChoices(view, agent, account, acts);
	return {
		title: t("Model"),
		subtitle: account
			? t("Runs {{model}} on {{account}}.", {
					model: runs,
					account: accountName(account, view.tables.model_server),
				})
			: t("Runs {{model}}.", { model: runs }),
		sections: [
			...(switching
				? [{ title: switching.text, choices: switchChoices(switching, ask) }]
				: route
					? [{ title: routeTitle(route), choices: switchChoices(route, ask) }]
					: []),
			...(models.length > 0
				? [
						{
							choices: models.map((choice) => ({
								label: choice.label,
								...(own?.model === choice.id
									? { note: own.tag }
									: choice.default
										? { note: t("Default") }
										: {}),
								checked: choice.id === current,
								// The one it runs takes back one picked for later.
								pick:
									choice.id === current && queued === null
										? () => {}
										: () => pick(choice.id),
							})),
						},
					]
				: []),
			...(moves.length > 0
				? [
						{
							title: t("Move to another plan"),
							choices: moves.map((move) => ({
								label: accountName(move.account, view.tables.model_server),
								detail: t("The conversation moves with the agent."),
								...(queued?.account === move.account.id
									? { note: queued.tag }
									: {}),
								page: () => moveSheet(view, move, pick),
							})),
						},
					]
				: []),
			...(cli.length > 0 ? [{ choices: cli }] : []),
		],
	};
};

/** The effort dialog's levels, in order, and the one the agent runs at. */
export type EffortPick = {
	readonly message: string;
	readonly levels: readonly EffortChoice[];
	readonly current: string | null;
};

/**
 * The effort dialog: the levels the agent's model takes, in order, with the
 * one it runs at picked, or the one it runs at once its turn ends, and the
 * one its model runs at when told none marked.
 */
export const effortPick = (view: ViewState, agent: Agent): EffortPick => {
	const account = agent.account ? view.tables.account.get(agent.account) : undefined;
	const models = modelsOf(view, account);
	const effort = agent.effort ?? null;
	const level = effortShown(effort, agent.model, models);
	const queued = agent.queued_switch?.effort ?? null;
	return {
		message:
			queued === null
				? t("Runs at {{level}}.", { level })
				: t("Runs at {{level}}, then at {{next}} after this turn.", {
						level,
						next: effortLabel(queued),
					}),
		levels: effortChoices(effort, agent.model, models),
		current: queued ?? effortLevel(effort, agent.model, models),
	};
};

/** The models of an account the agent can move to, taking its conversation along. */
export const moveSheet = (
	view: ViewState,
	move: Move,
	pick: (model: string, account?: AccountId) => void
): SheetPage => ({
	title: t("Move to {{account}}", {
		account: accountName(move.account, view.tables.model_server),
	}),
	subtitle: t("The conversation moves with the agent."),
	sections: [
		{
			choices: moveModels(move).map((choice) => ({
				label: choice.label,
				pick: () => pick(choice.id, move.account.id),
			})),
		},
	],
});

/** What Stop agent asks first, in the desktop's words, under a stop sign. */
export const stopQuestion = (
	title: string
): { readonly title: string; readonly detail: string; readonly icon: SheetIcon } => ({
	title: t('Stop agent "{{title}}"?', { title }),
	detail: STOP_AGENT.detail,
	icon: "stop",
});

/**
 * Runs one of the controls and resolves to what went wrong, as the
 * desktop's header says it, such as "Couldn't stop the agent. …", or null.
 */
export const runControl = async (
	what: string,
	action: () => Promise<ActionResult>
): Promise<string | null> => {
	const why = failureOf(await attempt(action));
	return why === null
		? null
		: t(
				(
					{
						"stop the agent": "Couldn't stop the agent. {{reason}}",
						"change the permission mode":
							"Couldn't change the permission mode. {{reason}}",
						"change the model": "Couldn't change the model. {{reason}}",
						"change the effort level": "Couldn't change the effort level. {{reason}}",
					} as Record<string, string>
				)[what] ?? "Couldn't {{action}}. {{reason}}",
				{ action: what, reason: why }
			);
};

/** The dialog: the agent it's open on, or null, and what's in its box. */
export type RenameDialogState = { readonly agent: Agent | null; readonly draft: string };

export type RenameDialog = {
	readonly store: StoreApi<RenameDialogState>;
	/** Opens on the agent's name as it shows. */
	readonly open: (agent: Agent) => void;
	readonly edit: (draft: string) => void;
	readonly cancel: () => void;
	/** Closes and renames the agent. Resolves to what went wrong, or null. */
	readonly save: () => Promise<string | null>;
};

/** A closed dialog that renames through `renames`. */
export const createRenameDialog = (renames: Renames): RenameDialog => {
	// Closing keeps the draft, so the box doesn't empty as the dialog fades.
	const store = createStore<RenameDialogState>(() => ({ agent: null, draft: "" }));
	return {
		store,
		open: (agent) =>
			store.setState({ agent, draft: shownTitle(renames.store.getState(), agent) }),
		edit: (draft) => store.setState({ draft }),
		cancel: () => store.setState({ agent: null }),
		save: async () => {
			const { agent, draft } = store.getState();
			if (!agent) return null;
			store.setState({ agent: null });
			return renameAgent(renames, agent, draft);
		},
	};
};
