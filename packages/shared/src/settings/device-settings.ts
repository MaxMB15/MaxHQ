// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A device's settings as its `maxd` keeps them, with the defaults filled in
// for any it doesn't report. A save sends them all, so a client that
// changes one setting sends the rest as the device has them. Also what a
// device's settings page shares between apps: whether two sets are the
// same, the placement and keep-awake choices, and why a part can't change.

import {
	actionSettingsOf,
	filledActionSettings,
	keepsActionSettings,
	sameActionSettings,
} from "../actions/settings";
import { agentLimitsOf, keepsAgentLimits } from "../agent-limits/settings";
import { setsEffort } from "../agent-view/effort";
import {
	DEFAULT_WORKTREES_FOLDER,
	type DeviceId,
	FCM_SINCE,
	type WorktreeSettings,
} from "../bindings";
import type { DeviceSettings } from "../fleet/wire";
import {
	containerTokensOf,
	filledContainerTokens,
	makesContainerTokens,
	sameContainerTokens,
} from "../forge/container-tokens";
import {
	filledGitlabSettings,
	gitlabSettingsOf,
	readsGitlab,
	sameGitlabSettings,
} from "../forge/gitlab-settings";
import { t } from "../i18n";
import { wordingFor } from "../lib/os";
import { localSettingsOf, sameLocalSettings } from "../local-models/models";
import { runsLocalModels } from "../local-models/select";
import type { Option } from "../new-agent/spec";
import { sameTestHostSettings, testHostSettingsOf } from "../test-hosts/hosts";
import {
	filledRunGateSettings,
	runGateSettingsOf,
	runGateWire,
	sameRunGateSettings,
} from "../run-gates/settings";
import type { ViewState } from "../view/replica";
import { linkForDevice } from "../view/select";
import { makesWorktrees } from "../workspaces/worktrees";
import { DEFAULT_CHAT_GAP_MINUTES } from "./chat-gap";
import { filledNotify, sameNotify, settlesNotify } from "../notices/quiet";

import { filledCliUpdates, sameCliUpdates, updatesClis } from "./cli-updates";
import { knowsGuidance } from "./agent-guidance";
import { knowsChatgptSessions } from "./chatgpt-sessions";
import { fetchesWorktrees } from "./fetch-worktrees";
import { knowsClaudeArtifacts } from "./claude-artifacts";
import { DEFAULT_IDLE_RELEASE_MINUTES, releasesIdle } from "./idle-release";
import { DEFAULT_COMPACT_AT, knowsCompactAt } from "./compact-at";
import { DEFAULT_SETTLE_DAYS, keepsInboxes } from "./inbox";
import { continuesAtLimit } from "./limits";
import { DEFAULT_HISTORY_MIB, DEFAULT_MEMORY_ITEMS, keepsMemoryLimits } from "./memory";
import { knowsMissingAccess } from "./missing-access";
import { makesPlaces } from "../agent-access/move-place";
import { checksMoves, moveLimitsOf, sameMoveLimits } from "./move-limits";
import { filledPictures, keepsPictureSettings, samePictures } from "./pictures";
import { filledRouting, routesAgents, sameRouting } from "./priority-list";
import { deviceDefault } from "./permission";
import { knowsEveryProject } from "./every-project";
import { knowsReadRights } from "./read-rights";
import { filledRemembered, keepsRemembered, sameRemembered } from "./remembered-addresses";
import { sameResetNotes } from "./reset-notes";
import { DEFAULT_RESET_NOTICE_HOURS, sendsResetNotices } from "./reset-notice";
import { sameSavedFiles, savedFilesOf, savesFiles } from "./saved-files";
import { DEFAULT_KEEP_DAYS, prunesAttachments } from "./attachment-days";
import { knowsSetupTokens } from "./setup-tokens";
import { cleansUp } from "../clean-up/clean-up";
import { filledCleanUp, sameCleanUp } from "../clean-up/settings";
import { knowsShellIntegration } from "./shell-integration";
import { DEFAULT_UNMARKED_WORK, knowsUnmarkedWork } from "./unmarked-work";
import { DEFAULT_QUIET_MINUTES, knowsWorkflowQuiet } from "./workflow-quiet";
import { DEFAULT_REPEAT_MINUTES, knowsRepeatAlerts } from "./repeat-alerts";

/** Every setting a save sends. */
export type DeviceFields = Required<Omit<DeviceSettings, "device">>;

/** Where a device's worktrees go and when, with the defaults filled in. */
export const filledWorktreeSettings = (
	kept: WorktreeSettings | undefined
): Required<WorktreeSettings> => ({
	folder: kept?.folder ?? DEFAULT_WORKTREES_FOLDER,
	remove_settled: kept?.remove_settled ?? false,
});

/** A device's settings as it has them, with the defaults filled in. */
export const deviceSettingsOf = (view: ViewState, device: DeviceId): DeviceFields => {
	const kept = view.tables.device_settings.get(device);
	return {
		default_permission: deviceDefault(view, device),
		workspace_network: kept?.workspace_network ?? null,
		workspace_pool: kept?.workspace_pool ?? null,
		auto_settle_days: kept?.auto_settle_days ?? DEFAULT_SETTLE_DAYS,
		snooze_at_limit: kept?.snooze_at_limit ?? false,
		continue_claude_at_limit: kept?.continue_claude_at_limit ?? false,
		continue_codex_at_limit: kept?.continue_codex_at_limit ?? false,
		claude_effort: kept?.claude_effort ?? null,
		codex_effort: kept?.codex_effort ?? null,
		claude_compact_at: kept?.claude_compact_at ?? DEFAULT_COMPACT_AT,
		codex_compact_at: kept?.codex_compact_at ?? DEFAULT_COMPACT_AT,
		placement: kept?.placement ?? "normal",
		tool_updates: kept?.tool_updates ?? [],
		cursor_usage: kept?.cursor_usage ?? false,
		keep_awake: kept?.keep_awake ?? "charger",
		idle_release_minutes: kept?.idle_release_minutes ?? DEFAULT_IDLE_RELEASE_MINUTES,
		memory_items: kept?.memory_items ?? DEFAULT_MEMORY_ITEMS,
		history_mib: kept?.history_mib ?? DEFAULT_HISTORY_MIB,
		claude_setup_token: kept?.claude_setup_token ?? false,
		shell_integration: kept?.shell_integration ?? true,
		read_other_agents: kept?.read_other_agents ?? true,
		every_project: kept?.every_project ?? false,
		claude_artifacts: kept?.claude_artifacts ?? true,
		dispatcher_acts: kept?.dispatcher_acts ?? true,
		chat_gap_minutes: kept?.chat_gap_minutes ?? DEFAULT_CHAT_GAP_MINUTES,
		reset_notice_hours: kept?.reset_notice_hours ?? DEFAULT_RESET_NOTICE_HOURS,
		local_models: localSettingsOf(kept?.local_models),
		skill_library: kept?.skill_library ?? null,
		network: kept?.network ?? {},
		test_hosts: testHostSettingsOf(view, device),
		windows_shell: kept?.windows_shell ?? "auto",
		agent_limits: agentLimitsOf(view, device),
		pictures: filledPictures(kept?.pictures),
		missing_access: kept?.missing_access ?? "ask",
		unmarked_work: kept?.unmarked_work ?? DEFAULT_UNMARKED_WORK,
		actions: actionSettingsOf(view, device),
		run_gates: runGateWire(runGateSettingsOf(view, device)),
		gitlab: gitlabSettingsOf(view, device),
		workflow_quiet_minutes: kept?.workflow_quiet_minutes ?? DEFAULT_QUIET_MINUTES,
		worktrees: filledWorktreeSettings(kept?.worktrees),
		agent_guidance: kept?.agent_guidance ?? true,
		remembered_addresses: filledRemembered(kept?.remembered_addresses),
		move_limits: moveLimitsOf(view, device),
		repeat_alert_minutes: kept?.repeat_alert_minutes ?? DEFAULT_REPEAT_MINUTES,
		gitlab_containers: containerTokensOf(view, device),
		saved_files: savedFilesOf(view, device),
		clean_up: filledCleanUp(kept?.clean_up),
		attachment_days: kept?.attachment_days ?? DEFAULT_KEEP_DAYS,
		checkout_folder: kept?.checkout_folder ?? null,
		cli_updates: filledCliUpdates(kept?.cli_updates),
		chatgpt_sessions: kept?.chatgpt_sessions ?? true,
		reset_notes: kept?.reset_notes ?? [],
		fetch_worktrees: kept?.fetch_worktrees ?? true,
		notify: filledNotify(kept?.notify),
		routing: filledRouting(kept?.routing),
	};
};

/** Whether two sets of settings say the same, tool updates in any order. */
export const sameDeviceFields = (a: DeviceFields, b: DeviceFields): boolean =>
	a.default_permission === b.default_permission &&
	a.workspace_network === b.workspace_network &&
	a.workspace_pool === b.workspace_pool &&
	a.auto_settle_days === b.auto_settle_days &&
	a.snooze_at_limit === b.snooze_at_limit &&
	a.continue_claude_at_limit === b.continue_claude_at_limit &&
	a.continue_codex_at_limit === b.continue_codex_at_limit &&
	a.claude_effort === b.claude_effort &&
	a.codex_effort === b.codex_effort &&
	a.claude_compact_at === b.claude_compact_at &&
	a.codex_compact_at === b.codex_compact_at &&
	a.placement === b.placement &&
	a.cursor_usage === b.cursor_usage &&
	a.keep_awake === b.keep_awake &&
	a.idle_release_minutes === b.idle_release_minutes &&
	a.memory_items === b.memory_items &&
	a.history_mib === b.history_mib &&
	a.claude_setup_token === b.claude_setup_token &&
	a.shell_integration === b.shell_integration &&
	a.windows_shell === b.windows_shell &&
	a.agent_limits.memory_mode === b.agent_limits.memory_mode &&
	a.agent_limits.memory_cap_gib === b.agent_limits.memory_cap_gib &&
	a.agent_limits.cores === b.agent_limits.cores &&
	samePictures(filledPictures(a.pictures), filledPictures(b.pictures)) &&
	a.read_other_agents === b.read_other_agents &&
	a.every_project === b.every_project &&
	a.missing_access === b.missing_access &&
	a.claude_artifacts === b.claude_artifacts &&
	a.dispatcher_acts === b.dispatcher_acts &&
	a.chat_gap_minutes === b.chat_gap_minutes &&
	a.reset_notice_hours === b.reset_notice_hours &&
	a.unmarked_work === b.unmarked_work &&
	a.workflow_quiet_minutes === b.workflow_quiet_minutes &&
	a.worktrees.folder === b.worktrees.folder &&
	a.worktrees.remove_settled === b.worktrees.remove_settled &&
	a.agent_guidance === b.agent_guidance &&
	a.chatgpt_sessions === b.chatgpt_sessions &&
	a.fetch_worktrees === b.fetch_worktrees &&
	sameRemembered(
		filledRemembered(a.remembered_addresses),
		filledRemembered(b.remembered_addresses)
	) &&
	sameMoveLimits(a.move_limits, b.move_limits) &&
	a.repeat_alert_minutes === b.repeat_alert_minutes &&
	sameSavedFiles(a.saved_files, b.saved_files) &&
	sameCleanUp(filledCleanUp(a.clean_up), filledCleanUp(b.clean_up)) &&
	a.attachment_days === b.attachment_days &&
	a.checkout_folder === b.checkout_folder &&
	sameCliUpdates(a.cli_updates, b.cli_updates) &&
	sameResetNotes(a.reset_notes, b.reset_notes) &&
	sameNotify(a.notify, b.notify) &&
	sameRouting(a.routing, b.routing) &&
	sameActionSettings(filledActionSettings(a.actions), filledActionSettings(b.actions)) &&
	sameRunGateSettings(filledRunGateSettings(a.run_gates), filledRunGateSettings(b.run_gates)) &&
	sameGitlabSettings(filledGitlabSettings(a.gitlab), filledGitlabSettings(b.gitlab)) &&
	sameContainerTokens(
		filledContainerTokens(a.gitlab_containers),
		filledContainerTokens(b.gitlab_containers)
	) &&
	sameLocalSettings(a.local_models, b.local_models) &&
	a.skill_library === b.skill_library &&
	a.network.on === b.network.on &&
	a.network.port === b.network.port &&
	a.tool_updates.length === b.tool_updates.length &&
	a.tool_updates.every((tool) => b.tool_updates.includes(tool)) &&
	sameTestHostSettings(a.test_hosts, b.test_hosts);

/** How readily new agents you don't place go to the device. */
export const PLACEMENT_OPTIONS: readonly Option[] = [
	{
		value: "prefer",
		get label() {
			return t("Prefer");
		},
		get detail() {
			return t("Counts twice when MaxHQ weighs devices");
		},
	},
	{
		value: "normal",
		get label() {
			return t("Normal");
		},
	},
];

/**
 * Whether `device` is a Mac, or a Linux or Windows device whose `maxd` came
 * with the port: protocol FCM_SINCE, the port's first, is also the first
 * whose `maxd` holds those systems awake and reads Cursor's login there.
 * An older one does neither, so its settings would do nothing.
 */
const macOrPortedPc = (view: ViewState, device: DeviceId): boolean => {
	const os = view.tables.device.get(device)?.os;
	if (os === "macos") return true;
	if (os !== "linux" && os !== "windows") return false;
	const protocol = linkForDevice(view, device)?.protocol ?? null;
	return protocol !== null && protocol >= FCM_SINCE;
};

/** Whether a device's `maxd` can keep it from sleeping. */
export const keepsAwake = (view: ViewState, device: DeviceId): boolean =>
	macOrPortedPc(view, device);

/** Whether a device's `maxd` can read this month's Cursor usage. */
export const readsCursorUsage = (view: ViewState, device: DeviceId): boolean =>
	macOrPortedPc(view, device);

/**
 * The Cursor usage card's note and line for the systems of the devices it
 * lists. A Mac's `maxd` reads the Cursor CLI's login from the Keychain, and
 * a Linux or Windows one from the CLI's own auth.json, so a card with both
 * says both. A Mac-only card keeps the Mac's words.
 */
export const cursorUsageText = (
	oses: readonly (string | null | undefined)[]
): { readonly hint: string; readonly sub: string } => {
	const pc = oses.find((os) => wordingFor(os) !== undefined);
	const wording = { context: wordingFor(pc) };
	return {
		hint: t("Off by default. One Mac covers the whole account", wording),
		sub:
			pc !== undefined && oses.includes("macos")
				? t(
						"maxd reads the Cursor CLI's saved login from the Keychain on a Mac, where macOS asks you once to allow it, and from the CLI's auth.json file on Linux and Windows. It then asks Cursor for this month's usage through an endpoint Cursor doesn't document, so it may stop working.",
						wording
					)
				: t(
						"maxd reads the Cursor CLI's saved login from the Keychain, and macOS asks you once to allow it. It then asks Cursor for this month's usage through an endpoint Cursor doesn't document, so it may stop working.",
						wording
					),
	};
};

/** When a device's `maxd` keeps it awake, worded for the device's system. */
export const keepAwakeOptions = (os: string | null | undefined): readonly Option[] => {
	const wording = { context: wordingFor(os) };
	return [
		{
			value: "charger",
			get label() {
				return t("On the charger");
			},
			get detail() {
				return t(
					"Awake whenever it's plugged in. On battery, only while an agent is working.",
					wording
				);
			},
		},
		{
			value: "always",
			get label() {
				return t("Always");
			},
			get detail() {
				return t(
					"Awake whenever maxd runs, on battery too. A Mac left unplugged runs until its battery is low.",
					wording
				);
			},
		},
		{
			value: "working",
			get label() {
				return t("While agents work");
			},
			get detail() {
				return t("Awake only while an agent on this Mac is working.", wording);
			},
		},
		{
			value: "off",
			get label() {
				return t("Off");
			},
			get detail() {
				return t("MaxHQ never keeps this Mac awake, even while an agent works.", wording);
			},
		},
	];
};

/** Names to pick from, such as a host's Incus networks, each its own label. */
export const nameOptions = (names: readonly string[]): Option[] =>
	names.map((name) => ({ value: name, label: name }));

/**
 * Why each part of a device's settings can't change now, or null where it
 * can. `offline` says the device doesn't answer, which keeps every part
 * from changing; the others add a `maxd` too old for that part.
 */
export type SettingsWhy = {
	readonly offline: string | null;
	readonly inbox: string | null;
	readonly limits: string | null;
	/** The notice before a banked reset expires. */
	readonly resetNotice: string | null;
	readonly idle: string | null;
	readonly memory: string | null;
	readonly tokens: string | null;
	readonly effort: string | null;
	readonly shell: string | null;
	readonly reads: string | null;
	/** Whether Claude agents may use their tools for claude.ai pages. */
	readonly artifacts: string | null;
	/** The local model settings, which need a `maxd` that runs local models. */
	readonly local: string | null;
	/** The memory and CPU limits for agents. */
	readonly agentLimits: string | null;
	/** How pictures are fitted for agents. */
	readonly pictures: string | null;
	/** What happens when an agent needs access it doesn't have. */
	readonly access: string | null;
	/** What background commands an agent didn't mark count as. */
	readonly unmarked: string | null;
	/** Where Claude Code and Codex agents compact their conversation. */
	readonly compactAt: string | null;
	/** The timings for actions agents ask you to do, which need a `maxd` that has them. */
	readonly actions: string | null;
	/** How often GitLab is read, which needs a `maxd` that reads it. */
	readonly gitlab: string | null;
	/** When a workflow run goes quiet, which needs a `maxd` that says so. */
	readonly workflowQuiet: string | null;
	/** Where agents' worktrees go and when, which needs a `maxd` that makes them. */
	readonly worktrees: string | null;
	/** Whether what they start from is fetched first, which needs a `maxd` that fetches. */
	readonly fetchWorktrees: string | null;
	/** Whether new agents get the guidance on replies, which needs a `maxd` that has it. */
	readonly guidance: string | null;
	/** How long and how many old addresses the phones keep, which needs a `maxd` that keeps it. */
	readonly remembered: string | null;
	/** The room an agent that moves there needs, which an older `maxd` never checks. */
	readonly moves: string | null;
	/** How long a repeated alert stays quiet, which needs a `maxd` that keeps it. */
	readonly repeatAlerts: string | null;
	/** Which agents notify you, which needs a `maxd` that settles it. */
	readonly notify: string | null;
	/** The priority list, which needs a `maxd` that moves agents along one. */
	readonly routing: string | null;
	/** How GitLab projects' containers get tokens, which needs a `maxd` that makes them. */
	readonly containerTokens: string | null;
	/** The files saved around agents' turns, which an older `maxd` saves none of. */
	readonly savedFiles: string | null;
	/** What goes once its work is finished, which an older `maxd` never looks for. */
	readonly cleanUp: string | null;
	/** How long the files in old conversations stay, which an older `maxd` keeps forever. */
	readonly attachments: string | null;
	/** Where a move makes a checkout, which needs a `maxd` that makes them. */
	readonly checkouts: string | null;
	/** When an agent on an old CLI moves to the new, which needs a `maxd` that moves it. */
	readonly clis: string | null;
	/** Whether the ChatGPT app's Codex sessions show, which needs a `maxd` that finds them. */
	readonly chatgpt: string | null;
	/** Whether the sidebar lists every folder, which an older `maxd` always has it do. */
	readonly projects: string | null;
};

/** Why each part of `device`'s settings can't change, given whether it answers. */
export const settingsWhy = (
	view: ViewState,
	device: DeviceId,
	name: string,
	live: boolean
): SettingsWhy => {
	const offline = live ? null : t("Connect to {{name}} to change it.", { name });
	const tooOld = (knows: boolean, these: boolean) =>
		offline ??
		(knows
			? null
			: these
				? t("{{name}}'s maxd is too old for these. Update it first.", { name })
				: t("{{name}}'s maxd is too old for this. Update it first.", { name }));
	return {
		offline,
		inbox: tooOld(keepsInboxes(view, device), true),
		limits: tooOld(continuesAtLimit(view, device), false),
		resetNotice: tooOld(sendsResetNotices(view, device), false),
		idle: tooOld(releasesIdle(view, device), false),
		memory: tooOld(keepsMemoryLimits(view, device), true),
		tokens:
			offline ??
			(knowsSetupTokens(view, device)
				? null
				: t(
						"{{name}}'s maxd is too old for this, and takes setup-tokens. Update it first.",
						{
							name,
						}
					)),
		effort: tooOld(setsEffort(view, device), false),
		shell: tooOld(knowsShellIntegration(view, device), false),
		reads: tooOld(knowsReadRights(view, device), false),
		artifacts: tooOld(knowsClaudeArtifacts(view, device), false),
		local: tooOld(runsLocalModels(view, device), true),
		agentLimits: tooOld(keepsAgentLimits(view, device), true),
		pictures: tooOld(keepsPictureSettings(view, device), true),
		access: tooOld(knowsMissingAccess(view, device), false),
		unmarked: tooOld(knowsUnmarkedWork(view, device), false),
		compactAt: tooOld(knowsCompactAt(view, device), false),
		actions: tooOld(keepsActionSettings(view, device), true),
		gitlab: tooOld(readsGitlab(view, device), true),
		workflowQuiet: tooOld(knowsWorkflowQuiet(view, device), false),
		worktrees: tooOld(makesWorktrees(view, device), true),
		fetchWorktrees: tooOld(fetchesWorktrees(view, device), false),
		guidance: tooOld(knowsGuidance(view, device), false),
		remembered: tooOld(keepsRemembered(view, device), true),
		moves: tooOld(checksMoves(view, device), true),
		repeatAlerts: tooOld(knowsRepeatAlerts(view, device), false),
		notify: tooOld(settlesNotify(view, device), true),
		routing: tooOld(routesAgents(view, device), true),
		containerTokens: tooOld(makesContainerTokens(view, device), true),
		savedFiles: tooOld(savesFiles(view, device), true),
		cleanUp: tooOld(cleansUp(view, device), true),
		attachments: tooOld(prunesAttachments(view, device), false),
		checkouts: tooOld(makesPlaces(view, device), false),
		clis: tooOld(updatesClis(view, device), false),
		chatgpt: tooOld(knowsChatgptSessions(view, device), false),
		projects: tooOld(knowsEveryProject(view, device), false),
	};
};

/** What keeps a part from changing. */
export type SettingBlock = {
	/** Whether it can't change now. */
	readonly off: boolean;
	/** Why, unless it's only that the device doesn't answer, which its page says once. */
	readonly reason: string | null;
};

/** Each part's block, by the same names as its reason. */
export type SettingsBlocks = { readonly [Part in keyof SettingsWhy]: SettingBlock };

/**
 * What keeps each part of `device`'s settings from changing, for a page
 * that says itself when the device doesn't answer.
 */
export const settingsBlocks = (
	view: ViewState,
	device: DeviceId,
	name: string,
	live: boolean
): SettingsBlocks =>
	Object.fromEntries(
		Object.entries(settingsWhy(view, device, name, live)).map(([part, why]) => [
			part,
			{ off: why !== null, reason: live ? why : null },
		])
	) as SettingsBlocks;
