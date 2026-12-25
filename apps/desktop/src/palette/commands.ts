// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The commands the palette offers now. Each calls what its menu or key
// calls, and one that can't run now is left out. The ones about an agent
// act on the agent you're looking at and name it, or its lead when the
// inbox moves the two together. They come from the list its menus draw,
// less what ends or deletes it, which stays in the menus.

import type { Services } from "@/app/services";
import { agentActions } from "@/agent-actions/list";
import { openNextWaiting } from "@/app/open-agent";
import type { EditorOpening } from "@/agent-view/open-in";
import { focusActivePane } from "@/agent-view/pane-focus";
import { closePane, toggleMaximized } from "@/layout/commands";
import { panesOf } from "@/layout/panes";
import { focusDispatcher } from "@/layout/parts";
import { keyHint, SHORTCUTS } from "@/layout/shortcuts";
import { canSplitPane, splitPane } from "@/layout/split";
import { openNewAgent } from "@/new-agent/store";
import { openSettings } from "@/settings/store";
import { toggleShortcutList } from "@/shortcut-list/store";
import { focusFilter } from "@/sidebar/filter";
import { setPrefs } from "@/sidebar/prefs";
import { startNote } from "@/sidebar/project-menu";
import { toggleSidebar } from "@/sidebar/toggle";
import { confirmAndStart } from "@/sidebar/update-capsule";
import { chordFrom, chordHint } from "@/keys/chord";
import { runAgain, runCommand, stopCommand } from "@/project-commands/actions";
import { openNewTask } from "@/tasks/new-task";
import { startTour } from "@/tour/store";
import type { Agent, Timestamp, TurnId } from "@maxhq/shared/bindings";
import { canClone } from "@maxhq/shared/clone/clone-form";
import type { UpdatePlan } from "@maxhq/shared/fleet/update-view";
import { projectForge } from "@maxhq/shared/forge/sign-ins";
import { forgeTerms } from "@maxhq/shared/forge/terms";
import { t } from "@maxhq/shared/i18n";
import type { Entry } from "@maxhq/shared/palette/entries";
import { runFor } from "@maxhq/shared/project-commands/runs";
import { commandsFor } from "@maxhq/shared/project-commands/saved";
import { pullsReach } from "@maxhq/shared/pulls/app";
import { listedProjects } from "@maxhq/shared/view/own-projects";
import type { ViewState } from "@maxhq/shared/view/replica";
import { needsYou } from "@maxhq/shared/view/select";
import { deviceTasks } from "@maxhq/shared/tasks/place";
import { dispatcherDevice } from "@maxhq/shared/dispatch/reach";
import { TOUR_IDS, TOUR_TITLE } from "@maxhq/shared/tour/tour";
import { tourOf } from "@maxhq/shared/tour/tours";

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

// The ones about an agent that show before you type.
const COMMON: ReadonlySet<string> = new Set(["settle", "changes"]);

type Extra = Partial<Pick<Entry, "detail" | "terms" | "hint" | "common">>;

const command = (id: string, title: string, run: () => void, extra: Extra = {}): Entry => ({
	key: `command:${id}`,
	title,
	detail: "",
	terms: [],
	...extra,
	target: { kind: "command", run },
});

// The agent's own, from the list its menus draw. Each choice of one, such as
// a model, is a line of its own, and the one it has now is left out.
const agentCommands = (
	services: Services,
	{ agent, ...context }: CommandContext
): readonly Entry[] => {
	if (!agent) return [];
	return agentActions(services, { ...context, agent }).flatMap((action) => {
		if (action.danger || action.off !== undefined) return [];
		const { id, label, on, terms = [], shortcut } = action;
		if (action.run) {
			return [
				command(id, label, action.run, {
					detail: on,
					terms,
					hint: shortcut && keyHint(shortcut),
					common: COMMON.has(id),
				}),
			];
		}
		return action.choices
			.filter((choice) => !choice.current)
			.map((choice) =>
				command(
					`${id}:${choice.id}`,
					t("{{action}}: {{choice}}", { action: label, choice: choice.label }),
					choice.run,
					{ detail: choice.detail ? `${choice.detail} · ${on}` : on, terms }
				)
			);
	});
};

// The commands the agent's project keeps, which run in the agent's folder.
// One that runs there already shows, stops or starts over.
const projectCommands = (services: Services, { view, agent }: CommandContext): Entry[] => {
	const kept = agent && commandsFor(view, agent.id);
	if (!kept || kept.blocked !== null) return [];
	const { projectName: project } = kept;
	return kept.commands.flatMap((saved): Entry[] => {
		const { name } = saved;
		const chord = chordFrom(saved.key);
		const extra = { detail: saved.command, terms: [t("Run"), t("Terminal")] };
		const run = () => void runCommand(services, agent.id, saved);
		const hint = chord ? chordHint(chord) : undefined;
		if (!runFor(view, agent.id, saved)?.running)
			return [
				command(`run:${name}`, t("Run {{name}} in {{project}}", { name, project }), run, {
					...extra,
					hint,
				}),
			];
		return [
			command(`run:${name}`, t("Show {{name}} in {{project}}", { name, project }), run, {
				...extra,
				hint,
			}),
			command(
				`run-stop:${name}`,
				t("Stop {{name}} in {{project}}", { name, project }),
				() => void stopCommand(services, agent.id, saved),
				extra
			),
			command(
				`run-again:${name}`,
				t("Run {{name}} again in {{project}}", { name, project }),
				() => void runAgain(services, agent.id, saved),
				extra
			),
		];
	});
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
		...(group && canSplitPane(services, "right")
			? [
					command(
						"split-right",
						t("Split right"),
						() => then(splitPane(services, "right")),
						{ hint: keyHint(SHORTCUTS.splitRight) }
					),
				]
			: []),
		...(group && canSplitPane(services, "below")
			? [
					command(
						"split-down",
						t("Split down"),
						() => then(splitPane(services, "below")),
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
		...(api && group?.activePanel
			? [
					command("close", t("Close the tab"), () => then(closePane(api)), {
						detail: group.activePanel.title ?? "",
						hint: keyHint(SHORTCUTS.close),
					}),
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

// What isn't about the agent or its panes: a note, a task, the dispatcher
// and the filter.
const elsewhereCommands = (services: Services, { view, agent }: CommandContext): Entry[] => {
	const own = agent && view.tables.workspace.get(agent.workspace)?.project;
	const projects = listedProjects(view, own ?? null).sort(
		(a, b) => Number(b.id === own) - Number(a.id === own)
	);
	return [
		...projects.map((project) =>
			command(`note:${project.id}`, t("New note"), () => startNote(services, project.id), {
				detail: project.name,
			})
		),
		...(deviceTasks(view).length > 0
			? [command("task", t("New scheduled task"), () => openNewTask(services))]
			: []),
		...(dispatcherDevice(view)
			? [command("dispatcher", t("Ask the dispatcher"), focusDispatcher)]
			: []),
		command("filter", t("Filter agents"), () => focusFilter(services), {
			hint: keyHint(SHORTCUTS.filter),
		}),
	];
};

// One line for each tour, found by what you'd ask, such as "how do I commit".
// One with nothing to show it on says so once you pick it.
const tourCommands = (services: Services): Entry[] =>
	TOUR_IDS.map((id) => {
		const { detail, terms } = tourOf(id);
		return command(
			`tour:${id}`,
			t("Show me: {{title}}", { title: t(TOUR_TITLE[id]) }),
			() => startTour(services, id),
			{ detail, terms: [...terms, t("How do I"), t("Help"), t("Tutorial")] }
		);
	});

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
		...(canClone(view)
			? [
					command(
						"clone",
						t("Clone a repository…"),
						() => openNewAgent(services, null, true),
						{ terms: [t("Add a project"), "git clone", "GitHub", "GitLab", "URL"] }
					),
				]
			: []),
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
		...projectCommands(services, context),
		...agentCommands(services, context),
		...paneCommands(services),
		...elsewhereCommands(services, context),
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
		...tourCommands(services),
		...(updates && updates.rows.length > 0
			? [
					command("update", t("Update everything"), updateAll(services, updates), {
						detail: updates.summary ?? "",
					}),
				]
			: []),
		...listedProjects(view)
			.filter((project) => pullsReach(view, project, now))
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
