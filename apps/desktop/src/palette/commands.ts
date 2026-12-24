// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The commands the palette offers now. Each calls what its menu or key
// calls, and one that can't run now is left out. The ones about an agent
// act on the agent you're looking at and name it, or its lead when the
// inbox moves the two together. None of them stops or deletes anything:
// those stay in the menus that ask first.

import type { Services } from "@/app/services";
import { forkAgent } from "@/app/fork-agent";
import { openAgent, openNextWaiting } from "@/app/open-agent";
import type { EditorOpening } from "@/agent-view/open-in";
import { headerAsks } from "@/agent-view/header-asks";
import { focusActivePane } from "@/agent-view/pane-focus";
import { askRewind } from "@/agent-view/rewind-dialog";
import { canSplit, splitGroup, toggleMaximized } from "@/layout/commands";
import { panesOf } from "@/layout/panes";
import { keyHint, SHORTCUTS } from "@/layout/shortcuts";
import { openNewAgent } from "@/new-agent/store";
import { openSettings } from "@/settings/store";
import { toggleShortcutList } from "@/shortcut-list/store";
import { runChoice } from "@/sidebar/commands";
import { prefsOf, setPrefs } from "@/sidebar/prefs";
import { snoozeChoices } from "@/sidebar/snooze-choices";
import { toggleSidebar } from "@/sidebar/toggle";
import { confirmAndStart } from "@/sidebar/update-capsule";
import { openAgentShell } from "@/terminal/actions";
import { FORK_WORDS } from "@maxhq/shared/agent-view/fork";
import { REWIND_WORDS } from "@maxhq/shared/agent-view/rewind";
import { canMove, moveBlocked } from "@maxhq/shared/agent-view/move-agent";
import type { Agent, Timestamp, TurnId } from "@maxhq/shared/bindings";
import type { UpdatePlan } from "@maxhq/shared/fleet/update-view";
import { projectForge } from "@maxhq/shared/forge/sign-ins";
import { forgeTerms } from "@maxhq/shared/forge/terms";
import { t } from "@maxhq/shared/i18n";
import type { Entry } from "@maxhq/shared/palette/entries";
import { pullsReach } from "@maxhq/shared/pulls/app";
import { supportsTerminals } from "@maxhq/shared/terminal/select";
import { inboxMenu, inboxTargets } from "@maxhq/shared/view/inbox-actions";
import { all, type ViewState } from "@maxhq/shared/view/replica";
import { needsYou } from "@maxhq/shared/view/select";

/** What the commands are worked out from, besides the window's own state. */
export type CommandContext = {
	readonly view: ViewState;
	readonly now: Timestamp;
	/** The agent you're looking at, if any. */
	readonly agent: Agent | undefined;
	/** The newest turn of its that can be forked after, if any. */
	readonly forkTurn: TurnId | null;
	/** The turn your last message to it started, while it can go back there. */
	readonly rewindTurn: TurnId | null;
	/** The editor its folder opens in, when one can open it. */
	readonly editor: EditorOpening | null;
	/** What Update everything would do, or null while a run is going. */
	readonly updates: UpdatePlan | null;
};

type Extra = Partial<Pick<Entry, "detail" | "terms" | "hint" | "common">>;

const command = (id: string, title: string, run: () => void, extra: Extra = {}): Entry => ({
	key: `command:${id}`,
	title,
	detail: "",
	terms: [],
	...extra,
	target: { kind: "command", run },
});

// Settle, pin and snooze, which move a sub-agent's lead.
const inboxCommands = (services: Services, { view, now, agent }: CommandContext): Entry[] => {
	const lead = agent && view.tables.agent.get(agent.parent ?? agent.id);
	if (!lead) return [];
	const menu = inboxMenu(view, inboxTargets(view, [lead.id]), now);
	const { settle, pin, wake } = menu;
	const detail = lead.title;
	const snoozes = snoozeChoices(services, menu, prefsOf(services).getState().snoozePresets, now);
	return [
		...(settle
			? [
					command("settle", settle.label, () => runChoice(services, settle), {
						detail,
						hint:
							settle.steps[0]?.change.change === "settle"
								? keyHint(SHORTCUTS.settle)
								: undefined,
						common: true,
					}),
				]
			: []),
		...(pin
			? [
					command("pin", pin.label, () => runChoice(services, pin), {
						detail,
						hint: keyHint(SHORTCUTS.pin),
					}),
				]
			: []),
		...(wake ? [command("wake", wake.label, () => runChoice(services, wake), { detail })] : []),
		...(snoozes ? [...snoozes.times, snoozes.custom] : []).map((choice) =>
			command(
				`snooze:${choice.id}`,
				t("Snooze: {{when}}", { when: choice.label }),
				choice.run,
				{ detail }
			)
		),
	];
};

// What the header and its menu do with the agent. Its pane may be out of
// sight, so each shows it first.
const headerCommands = (
	services: Services,
	{ view, agent, forkTurn, rewindTurn, editor }: CommandContext
): Entry[] => {
	if (!agent) return [];
	const detail = agent.title;
	const device = view.tables.workspace.get(agent.workspace)?.device;
	const inHeader = (what: "rename" | "move") => () => {
		openAgent(services, agent.id);
		headerAsks.ask(agent.id, what);
	};
	return [
		command(
			"changes",
			t("Show changes"),
			() => {
				openAgent(services, agent.id);
				panesOf(services).openChanges(agent.id);
			},
			{ detail, hint: keyHint(SHORTCUTS.changes), common: true }
		),
		command("rename", t("Rename"), inHeader("rename"), { detail }),
		...(forkTurn !== null
			? [
					command(
						"fork",
						FORK_WORDS.label,
						() => {
							// A refusal shows in its conversation.
							openAgent(services, agent.id);
							void forkAgent(services, agent.id, forkTurn);
						},
						{ detail }
					),
				]
			: []),
		...(rewindTurn !== null
			? [
					command(
						"rewind",
						REWIND_WORDS.lastMessage,
						() => {
							openAgent(services, agent.id);
							askRewind(services, agent.id, rewindTurn);
						},
						{ detail, terms: [REWIND_WORDS.label] }
					),
				]
			: []),
		...(canMove(view, agent) && moveBlocked(view, agent) === null
			? [command("move", t("Move to…"), inHeader("move"), { detail })]
			: []),
		...(editor
			? [
					command(
						"editor",
						t("Open in {{label}}", { label: editor.label }),
						editor.open,
						{
							detail,
						}
					),
				]
			: []),
		...(device !== undefined && supportsTerminals(view, device)
			? [
					command(
						"terminal",
						t("Open terminal"),
						() => {
							openAgent(services, agent.id);
							void openAgentShell(services, agent.id);
						},
						{ detail, hint: keyHint(SHORTCUTS.terminal) }
					),
				]
			: []),
	];
};

// The panes' commands, while the panes show.
const paneCommands = (services: Services): Entry[] => {
	const panes = panesOf(services);
	const api = panes.api();
	const { mode, pullsOf } = services.ui.getState();
	const group = mode === "projects" && pullsOf === null ? api?.activeGroup : undefined;
	// Typing carries on in the pane a command moved, as after its key.
	const then = (moved: boolean) => {
		if (moved) focusActivePane(services);
	};
	return [
		...(api && group && canSplit(group)
			? [
					command(
						"split-right",
						t("Split right"),
						() => then(splitGroup(api, group, "right")),
						{ hint: keyHint(SHORTCUTS.splitRight) }
					),
					command(
						"split-down",
						t("Split down"),
						() => then(splitGroup(api, group, "below")),
						{ hint: keyHint(SHORTCUTS.splitDown) }
					),
				]
			: []),
		...(group && group.api.location.type !== "floating"
			? [
					command(
						"maximize",
						t("Maximize or restore the pane"),
						() => then(toggleMaximized(group)),
						{ hint: keyHint(SHORTCUTS.maximize) }
					),
				]
			: []),
		...(panes.canReopen()
			? [
					command("reopen", t("Reopen the last closed tab"), () => then(panes.reopen()), {
						hint: keyHint(SHORTCUTS.reopen),
					}),
				]
			: []),
	];
};

// The run shows in the sidebar's devices list, so that comes into view.
const updateAll = (services: Services, plan: UpdatePlan) => () => {
	services.ui.getState().setMode("devices");
	setPrefs(services, { open: true });
	void confirmAndStart(services, plan, Date.now());
};

/** The commands that can run now, the ones used most first. */
export const commandEntries = (services: Services, context: CommandContext): Entry[] => {
	const { view, now, updates } = context;
	return [
		command("new-agent", t("New agent"), () => openNewAgent(services), {
			hint: keyHint(SHORTCUTS.newAgent),
			common: true,
		}),
		...(needsYou(view, now).length > 0
			? [
					command(
						"next-waiting",
						t("Open the next agent waiting on you"),
						() => {
							if (openNextWaiting(services)) focusActivePane(services);
						},
						{ hint: keyHint(SHORTCUTS.nextWaiting), common: true }
					),
				]
			: []),
		...inboxCommands(services, context),
		...headerCommands(services, context),
		...paneCommands(services),
		command("sidebar", t("Show or hide the sidebar"), () => toggleSidebar(services), {
			hint: keyHint(SHORTCUTS.sidebar),
			common: true,
		}),
		command("settings", t("Open settings"), () => openSettings(services), {
			hint: keyHint(SHORTCUTS.settings),
			common: true,
		}),
		command("shortcuts", t("Show keyboard shortcuts"), () => toggleShortcutList(services), {
			hint: keyHint(SHORTCUTS.shortcuts),
			common: true,
		}),
		...(updates && updates.summary !== null
			? [
					command("update", t("Update everything"), updateAll(services, updates), {
						detail: updates.summary,
					}),
				]
			: []),
		...all(view, "project")
			.filter((project) => pullsReach(view, project, now))
			.sort((a, b) => a.name.localeCompare(b.name))
			.map((project) =>
				command(
					`pulls:${project.id}`,
					forgeTerms(projectForge(view, project)).list,
					() => services.ui.getState().openPulls(project.id),
					{ detail: project.name }
				)
			),
	];
};
