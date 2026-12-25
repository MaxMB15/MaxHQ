// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Every view scripts/bench/layout.mjs looks at, each with how to open it:
// the conversations, the panes beside each other, the pages, what opens from
// the header, the menus, the dialogs and each page of Settings. They open
// through the functions their buttons and keys call, or a click on the
// button when it has none, so they open in any language and at any size.

import { requestCompactAt } from "@/agent-limits/custom-compact";
import { headerAsks } from "@/agent-view/header-asks";
import { askRewind } from "@/agent-view/rewind-dialog";
import { openAgent } from "@/app/open-agent";
import type { Services } from "@/app/services";
import { requestConfirm } from "@/components/confirm";
import { showRestart } from "@/header/restart-list";
import { panesOf } from "@/layout/panes";
import { splitPane } from "@/layout/split";
import { openNewAgent } from "@/new-agent/store";
import { togglePalette } from "@/palette/store";
import { openCliSignIn } from "@/settings/cli-sign-in";
import { openSettings } from "@/settings/store";
import { toggleShortcutList } from "@/shortcut-list/store";
import { requestCustomSnooze } from "@/sidebar/custom-snooze";
import { openNewTask } from "@/tasks/new-task";
import { goToFile } from "@/viewer/go-to-file-store";
import { openCopyProject } from "@/workspaces/copy-store";
import type { AgentId } from "@maxhq/shared/bindings";
import { DEVBOX, DEVBOX_LINK, CLAUDE, MAC } from "@maxhq/shared/data/mock-view";
import { NOTES_PROJECT } from "@maxhq/shared/data/mock-notes";
import { RUN_LEADS } from "@maxhq/shared/data/mock-workflow";
import {
	DEVICE_CARDS,
	DEVICE_TABS,
	LOGIN_VIEWS,
	SETTINGS_GROUPS,
	tabOf,
} from "@maxhq/shared/guide/settings-link";
import { t } from "@maxhq/shared/i18n";
import { all } from "@maxhq/shared/view/replica";
import { runsOf } from "@maxhq/shared/workflow/select";

/** The agent that has every badge. */
export const BADGED: AgentId = "agent-release";

/** The agents whose conversations hold every kind of card. */
const TALKS: readonly AgentId[] = [
	BADGED,
	"agent-weekly-report",
	"agent-tidy-pages",
	"agent-usage-popover",
	"agent-sync-drift",
	"agent-hdr",
	"agent-cursor-seek",
	"agent-gtfs",
	"agent-launch",
	"agent-reboot-bracket",
	"agent-sidebar-sort",
	"agent-m1-lead",
	RUN_LEADS.approve,
];

const PROJECT = "proj-maxhq";

/** A view, and what opens it. */
export type StressView = {
	readonly name: string;
	readonly open: (services: Services) => void | Promise<unknown>;
	/** Whether it's a conversation, which the script scrolls through. */
	readonly scrolls?: true;
};

const settled = () => new Promise((resolve) => setTimeout(resolve, 250));

const shows = (el: Element): boolean => el.getClientRects().length > 0;

const press = (selector: string, last = false): void => {
	const found = [...document.querySelectorAll<HTMLElement>(selector)].filter(shows);
	const el = last ? found.at(-1) : found[0];
	if (!el) throw new Error(`Nothing to press at ${selector}`);
	const at = el.getBoundingClientRect();
	const init = { bubbles: true, cancelable: true, clientX: at.x + 5, clientY: at.y + 5 };
	for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"] as const)
		el.dispatchEvent(
			type.startsWith("pointer")
				? new PointerEvent(type, { ...init, pointerId: 1, pointerType: "mouse" })
				: new MouseEvent(type, init)
		);
};

const rightClick = (selector: string): void => {
	const el = [...document.querySelectorAll<HTMLElement>(selector)].find(shows);
	if (!el) throw new Error(`Nothing to click at ${selector}`);
	const { x, y } = el.getBoundingClientRect();
	el.dispatchEvent(
		new MouseEvent("contextmenu", {
			bubbles: true,
			cancelable: true,
			button: 2,
			clientX: x + 20,
			clientY: y + 8,
		})
	);
};

const named = (label: string): string => `[aria-label="${CSS.escape(label)}"]`;

const inPane = (agent: AgentId): string => `[data-agent-pane="${agent}"]`;

const ask =
	(what: Parameters<typeof headerAsks.ask>[1], agent = BADGED) =>
	async (services: Services) => {
		openAgent(services, agent);
		await settled();
		headerAsks.ask(agent, what);
	};

const settings = (
	name: string,
	place: NonNullable<Parameters<typeof openSettings>[1]>
): StressView => ({
	name: `Settings: ${name}`,
	open: (services) => openSettings(services, place),
});

const device = (name: string, link: string): StressView => ({
	name: `Device: ${name}`,
	open: (services) => services.ui.getState().selectLink(link),
});

const split = (
	name: string,
	more: readonly (readonly ["right" | "below", AgentId])[],
	first = BADGED
): StressView => ({
	name,
	open: async (services) => {
		openAgent(services, first);
		await settled();
		for (const [side, agent] of more) {
			// A split needs a second tab to take along.
			openAgent(services, agent);
			await settled();
			splitPane(services, side);
			await settled();
		}
	},
});

/** Every view, in the order the script opens them. */
export const STRESS_VIEWS: readonly StressView[] = [
	{ name: "First screen", open: () => {} },
	...TALKS.map((agent): StressView => ({
		name: `Conversation: ${agent}`,
		open: (services) => openAgent(services, agent),
		scrolls: true,
	})),

	split("Two panes", [["right", "agent-weekly-report"]]),
	split("Three panes", [
		["right", "agent-sync-drift"],
		["right", "agent-tidy-pages"],
	]),
	split("Four panes", [
		["right", "agent-usage-popover"],
		["below", "agent-sync-drift"],
		["right", "agent-tidy-pages"],
	]),
	// Its card is of an agent it started.
	split("A lead in a low pane", [["below", "agent-launch"]], "agent-gtfs"),
	split(
		"A lead in four panes",
		[
			["right", "agent-reboot-bracket"],
			["below", "agent-sidebar-sort"],
			["right", "agent-launch"],
		],
		"agent-gtfs"
	),
	{
		name: "Eight tabs",
		open: async (services) => {
			for (const agent of TALKS.slice(0, 8)) {
				openAgent(services, agent);
				await settled();
			}
		},
	},

	{
		name: "Changes",
		open: async (services) => {
			openAgent(services, BADGED);
			await settled();
			panesOf(services).openChanges(BADGED);
		},
	},
	...(["Commit", "Open PR"] as const).map((button): StressView => ({
		name: `Changes: ${button}`,
		open: async (services) => {
			openAgent(services, BADGED);
			await settled();
			panesOf(services).openChanges(BADGED);
			await settled();
			await settled();
			const label = t(button);
			const found = [...document.querySelectorAll<HTMLElement>("button")].find(
				(el) => shows(el) && el.textContent?.trim().startsWith(label)
			);
			if (!found) throw new Error(`No ${label} button`);
			found.click();
		},
	})),
	{
		name: "Changes beside its agent",
		open: async (services) => {
			openAgent(services, BADGED);
			await settled();
			panesOf(services).openChanges(BADGED, { split: true });
		},
	},
	{ name: "Pull requests", open: (services) => services.ui.getState().openPulls(PROJECT) },
	{
		name: "Pull request beside an agent",
		open: async (services) => {
			openAgent(services, BADGED);
			await settled();
			const { view } = services.view.getState();
			const link = view.tables.agent.get(BADGED)?.pulls?.at(-1);
			if (!link) throw new Error("No pull request");
			services.ui.getState().openPull({ key: link.key, device: MAC });
		},
	},
	{
		name: "Pull request beside the list",
		open: async (services) => {
			services.ui.getState().openPulls(PROJECT);
			await settled();
			const { view } = services.view.getState();
			const link = view.tables.agent.get(BADGED)?.pulls?.at(-1);
			if (!link) throw new Error("No pull request");
			services.ui.getState().openPull({ key: link.key, device: MAC });
		},
	},
	{
		name: "Note",
		open: (services) => {
			const notes = all(services.view.getState().view, "project_notes");
			const note = notes.find((one) => one.project === NOTES_PROJECT)?.notes[0];
			if (!note) throw new Error("No note");
			panesOf(services).openNote(NOTES_PROJECT, note.note);
		},
	},
	{
		name: "File",
		open: (services) =>
			panesOf(services).openFile(BADGED, "apps/desktop/src/usage/popover.tsx"),
	},
	{
		name: "Terminal",
		open: async (services) => {
			openAgent(services, BADGED);
			await settled();
			window.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "`",
					code: "Backquote",
					ctrlKey: true,
					bubbles: true,
				})
			);
		},
	},
	{
		name: "Workflow",
		open: async (services) => {
			openAgent(services, RUN_LEADS.analysis);
			await settled();
			const run = runsOf(services.view.getState().view, RUN_LEADS.analysis)[0];
			if (run) panesOf(services).openRun(run.key);
		},
	},

	{
		name: "Dispatcher",
		open: () => {
			document
				.querySelector<HTMLElement>(
					"header [contenteditable], header input, header textarea"
				)
				?.focus();
		},
	},
	{ name: "Usage", open: () => press("header [aria-haspopup]") },
	{
		name: "Notifications",
		open: () =>
			press(`header ${named(t("Notifications"))}, header [title="${t("Notifications")}"]`),
	},
	{ name: "Palette", open: (services) => togglePalette(services) },
	{
		name: "Menu: agent",
		open: async (services) => {
			openAgent(services, BADGED);
			await settled();
			press(`${inPane(BADGED)} ${named(t("More"))}`);
		},
	},
	{ name: "Menu: agent in the sidebar", open: () => rightClick("[data-agent-row]") },
	{
		name: "Menu: composer",
		open: async (services) => {
			openAgent(services, BADGED);
			await settled();
			press(`${inPane(BADGED)} [aria-haspopup="menu"]`, true);
		},
	},

	{ name: "Devices", open: (services) => services.ui.getState().setMode("devices") },
	device("this Mac", "link-mac"),
	device("devbox", DEVBOX_LINK),

	{ name: "Dialog: new agent", open: (services) => openNewAgent(services, PROJECT) },
	{ name: "Dialog: new task", open: (services) => openNewTask(services) },
	{ name: "Dialog: shortcuts", open: (services) => toggleShortcutList(services) },
	{ name: "Dialog: access", open: ask("access") },
	{ name: "Dialog: move", open: ask("move") },
	{ name: "Dialog: link a pull request", open: ask("link") },
	{ name: "Dialog: rename in the header", open: ask("rename") },
	{ name: "Dialog: custom snooze", open: (services) => void requestCustomSnooze(services) },
	{ name: "Dialog: sign in", open: (services) => openCliSignIn(services, CLAUDE) },
	{
		name: "Dialog: copy project",
		open: (services) => openCopyProject(services, { project: PROJECT }),
	},
	{
		name: "Dialog: go to file",
		open: async (services) => {
			openAgent(services, BADGED);
			await settled();
			goToFile(services, BADGED);
		},
	},
	{
		name: "Dialog: compact at",
		open: (services) =>
			void requestCompactAt(services, {
				title: t("Compact at"),
				detail: services.view.getState().view.tables.agent.get(BADGED)?.title ?? "",
				tokens: 1_250_000,
			}),
	},
	{
		name: "Dialog: confirm",
		open: (services) => {
			const title = services.view.getState().view.tables.agent.get(BADGED)?.title ?? "";
			void requestConfirm(services, {
				title: t('Delete agent "{{title}}"?', { title }),
				detail: title,
				action: t("Delete"),
				alternative: t("Stop now"),
				lines: { label: t("Files"), items: [title, title, title], note: title },
			});
		},
	},
	{
		name: "Dialog: rewind",
		open: async (services) => {
			openAgent(services, "agent-usage-popover");
			await settled();
			askRewind(services, "agent-usage-popover", "agent-usage-popover:t0");
		},
	},
	{
		name: "Dialog: restarted agents",
		open: (services) => {
			const agents = all(services.view.getState().view, "agent")
				.slice(0, 12)
				.map((agent) => agent.id);
			showRestart(services, {
				device: MAC,
				restart: {
					boot_id: "boot-stress",
					at: Date.now(),
					resumed: agents.slice(0, 8),
					stopped: agents.slice(8),
				},
			});
		},
	},

	...SETTINGS_GROUPS.map((at) => settings(at, { kind: "page", at })),
	// A tab's last card is behind Advanced, so the fold is open too.
	...([MAC, DEVBOX] as const).flatMap((id) =>
		DEVICE_TABS.map((tab) => {
			const card = DEVICE_CARDS.findLast((each) => tabOf(each) === tab) ?? null;
			return settings(`${tab} of ${id}`, { kind: "device", device: id, card });
		})
	),
	settings("phone pushes", { kind: "page", at: "apns" }),
	...LOGIN_VIEWS.map((login) => settings(`login ${login}`, { kind: "login", login })),
	settings("project", { kind: "project", project: PROJECT }),
	settings("project skills", { kind: "project", project: PROJECT, tab: "skills" }),
	settings("skills", { kind: "skills" }),
	settings("scheduled tasks", { kind: "scheduled-tasks" }),
	settings("local models", { kind: "local-models" }),
	settings("agent CLIs", { kind: "clis" }),
];

// The app keeps its services in React's context, which nothing outside it
// can read, so this looks for them where React keeps the tree.
const services = (): Services => {
	const root = document.getElementById("root") as unknown as Record<string, unknown>;
	const key = Object.keys(root).find((name) => name.startsWith("__reactContainer$"));
	type Fiber = { memoizedProps?: { value?: unknown }; child?: Fiber; sibling?: Fiber };
	const next = [root[key ?? ""] as Fiber | undefined];
	while (next.length > 0) {
		const fiber = next.pop();
		if (!fiber) continue;
		const value = fiber.memoizedProps?.value as Partial<Services> | undefined;
		if (value?.source && value.view && value.ui) return value as Services;
		next.push(fiber.sibling, fiber.child);
	}
	throw new Error("The app hasn't started.");
};

/** What scripts/bench/layout.mjs calls in the page. */
export const stress = {
	views: STRESS_VIEWS.map(({ name, scrolls }) => ({ name, scrolls: scrolls === true })),
	open: async (name: string) => STRESS_VIEWS.find((view) => view.name === name)?.open(services()),
};
