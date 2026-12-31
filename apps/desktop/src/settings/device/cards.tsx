// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The cards of a device's settings, in order: the words Settings search
// finds each by, on which devices it shows, and the card itself. Which tab
// a card is on, and whether it sits in that tab's fold, is in
// `guide/settings-link`, since a link goes there too. The guide's map reads
// this list as well, so a card a device shows is a card the guide covers.

import type { ComponentType } from "react";

import { TestMachines } from "@/test-hosts/device-test-hosts";

import type { DeviceId } from "@maxhq/shared/bindings";
import { gitlabSignIns } from "@maxhq/shared/forge/sign-ins";
import type { DeviceCardId } from "@maxhq/shared/guide/settings-link";
import { t as translate } from "@maxhq/shared/i18n";
import { wordingFor } from "@maxhq/shared/lib/os";
import { GUIDANCE_WORDS } from "@maxhq/shared/settings/agent-guidance";
import { CHATGPT_WORDS, runsChatgpt } from "@maxhq/shared/settings/chatgpt-sessions";
import { connectionFacts } from "@maxhq/shared/settings/connection";
import { deviceSettingsOf, keepsAwake } from "@maxhq/shared/settings/device-settings";
import { effortDefaultRows } from "@maxhq/shared/settings/effort-defaults";
import { REMEMBERED_WORDS } from "@maxhq/shared/settings/remembered-addresses";
import { REPEAT_ALERT_WORDS } from "@maxhq/shared/settings/repeat-alerts";
import { picksWindowsShell } from "@maxhq/shared/settings/windows-shell";
import { WORKFLOW_QUIET_WORDS } from "@maxhq/shared/settings/workflow-quiet";
import { offersSkills } from "@maxhq/shared/skills/library";
import { kindLabel, offersTestHosts } from "@maxhq/shared/test-hosts/hosts";
import { placesOn } from "@maxhq/shared/test-hosts/place";
import type { ViewState } from "@maxhq/shared/view/replica";

import { agentNotifyTerms } from "../agent-notify";
import { attachmentsTerms } from "../attachments-settings";
import { cleanUpTerms } from "../clean-up";
import { gitlabContainersTerms } from "../gitlab-containers";
import { gitlabReadsTerms } from "../gitlab-reads";
import { pictureTerms } from "../picture-fit";
import { savedFilesTerms } from "../saved-files";
import { windowsShellTerms } from "../windows-shell";
import { worktreeTerms } from "../worktree-settings";
import type { DeviceCardProps } from "./card";
import { Attachments, Checkouts, FinishedWork, Pictures, SavedFiles, Worktrees } from "./files";
import { GitlabContainers, GitlabReads } from "./gitlab";
import { LimitsCard, ResetsCard } from "./limits";
import { NetworkCard, RememberedAddressesCard } from "./network";
import { NewAgentsCard } from "./new-agents";
import { ConnectionCard, LibraryCard, StatusCard } from "./overview";
import { PlacementCard } from "./placement";
import { PriorityListCard, priorityTerms } from "./priority-list";
import { AgentMemoryCard, HistoryCard, IdleCard, SleepCard } from "./resources";
import { AlertsCard, OutsideSessionsCard, SettlingCard } from "./settling";
import { SetupTokensCard, TerminalsCard } from "./terminals";
import { WorkspacesCard } from "./workspaces";

/** A card of a device's settings. */
export type DeviceCard = {
	readonly id: DeviceCardId;
	/** Its heading, then its controls' labels, on `device`. */
	readonly words: (view: ViewState, device: DeviceId) => readonly [string, ...string[]];
	/** Whether `device` has it. Every device does without one. */
	readonly shows?: (view: ViewState, device: DeviceId) => boolean;
	readonly Body: ComponentType<DeviceCardProps>;
};

const os = (view: ViewState, device: DeviceId) => view.tables.device.get(device)?.os;

const makesWorkspaces = (view: ViewState, device: DeviceId): boolean =>
	view.tables.device.get(device)?.workspace_host != null;

const hasNetworkAccess = (view: ViewState, device: DeviceId): boolean =>
	view.tables.network_access.has(device);

const CARDS: readonly DeviceCard[] = [
	{
		id: "status",
		words: () => [
			translate("Status"),
			translate("Route"),
			translate("Since"),
			translate("Agent CLIs"),
		],
		Body: StatusCard,
	},
	{
		id: "library",
		words: () => [translate("Skill library"), translate("Holds the skill library")],
		shows: offersSkills,
		Body: LibraryCard,
	},
	{
		id: "connection",
		words: (view, device) => [
			translate("Connection"),
			...connectionFacts(view, device).map((fact) => fact.label),
			translate("Address for the phone"),
		],
		Body: ConnectionCard,
	},
	{
		id: "new-agents",
		words: (view, device) => [
			translate("New agents"),
			translate("Default mode"),
			...effortDefaultRows(view, device, deviceSettingsOf(view, device)).map(
				(row) => row.title
			),
			translate("Compact at"),
			translate("Claude Code compacts at"),
			translate("Codex compacts at"),
			GUIDANCE_WORDS.group,
			GUIDANCE_WORDS.label,
		],
		Body: NewAgentsCard,
	},
	{
		id: "limits",
		words: () => [
			translate("Usage limits"),
			translate("Claude Code agents continue"),
			translate("Codex agents continue"),
			translate("Continue after the limit"),
			translate("Snooze at the limit"),
		],
		Body: LimitsCard,
	},
	{ id: "priority-list", words: priorityTerms, Body: PriorityListCard },
	{
		id: "settling",
		words: () => [
			translate("Settling"),
			translate("Auto-settle after"),
			translate("Background commands it didn't mark"),
		],
		Body: SettlingCard,
	},
	{
		id: "outside-sessions",
		words: () => [CHATGPT_WORDS.group, CHATGPT_WORDS.label],
		shows: runsChatgpt,
		Body: OutsideSessionsCard,
	},
	{
		id: "resets",
		words: () => [translate("Banked resets"), translate("Notice before one expires")],
		Body: ResetsCard,
	},
	{
		id: "placement",
		words: () => [
			translate("Placement"),
			translate("New agents you don't place"),
			translate("Agents that move here"),
			translate("Memory for a moved agent"),
			translate("Disk for a moved agent"),
			translate("CPU for a moved agent"),
		],
		Body: PlacementCard,
	},
	{
		id: "alerts",
		words: () => [
			translate("Alerts"),
			...agentNotifyTerms(),
			REPEAT_ALERT_WORDS.group,
			REPEAT_ALERT_WORDS.quiet,
			WORKFLOW_QUIET_WORDS.group,
			WORKFLOW_QUIET_WORDS.quiet,
		],
		Body: AlertsCard,
	},
	{
		id: "setup-tokens",
		words: () => [translate("Claude setup-tokens"), translate("Take setup-tokens")],
		Body: SetupTokensCard,
	},
	{ id: "worktrees", words: worktreeTerms, Body: Worktrees },
	{
		id: "checkouts",
		words: () => [translate("New checkouts"), translate("Folder for new checkouts")],
		Body: Checkouts,
	},
	{ id: "clean-up", words: cleanUpTerms, Body: FinishedWork },
	{ id: "saved-files", words: savedFilesTerms, Body: SavedFiles },
	{ id: "attachments", words: attachmentsTerms, Body: Attachments },
	{ id: "pictures", words: pictureTerms, Body: Pictures },
	{
		id: "idle",
		words: () => [translate("Idle agents"), translate("Stop idle CLIs after")],
		Body: IdleCard,
	},
	{
		id: "agent-memory",
		words: (view, device) => [
			translate("Memory"),
			translate("Memory mode"),
			translate("Also cap agents at"),
			...(os(view, device) === "linux" ? [translate("Also cap agents' CPU at")] : []),
		],
		Body: AgentMemoryCard,
	},
	{
		id: "sleep",
		words: (view, device) => [
			translate("Sleep"),
			translate("Keep this Mac awake", { context: wordingFor(os(view, device)) }),
		],
		shows: keepsAwake,
		Body: SleepCard,
	},
	{
		id: "terminals",
		words: (view, device) => [
			translate("Terminals"),
			translate("Shell integration"),
			...(picksWindowsShell(view, device) ? windowsShellTerms() : []),
		],
		Body: TerminalsCard,
	},
	{
		id: "workspaces",
		words: () => [translate("New workspaces"), translate("Network"), translate("Storage pool")],
		shows: makesWorkspaces,
		Body: WorkspacesCard,
	},
	{
		id: "history",
		words: () => [
			translate("History"),
			translate("Recent items kept in memory per agent"),
			translate("History kept per agent"),
		],
		Body: HistoryCard,
	},
	{
		id: "network",
		words: () => [
			translate("Network access"),
			translate("Port"),
			translate("Addresses for phones"),
		],
		shows: hasNetworkAccess,
		Body: NetworkCard,
	},
	{
		id: "gitlab-reads",
		words: gitlabReadsTerms,
		shows: (view, device) => gitlabSignIns(view).some((signIn) => signIn.device === device),
		Body: GitlabReads,
	},
	{
		// A device that makes workspaces makes containers for GitLab
		// projects too, with or without a sign-in there.
		id: "gitlab-containers",
		words: gitlabContainersTerms,
		shows: makesWorkspaces,
		Body: GitlabContainers,
	},
	{
		id: "remembered-addresses",
		words: () => [
			REMEMBERED_WORDS.group,
			REMEMBERED_WORDS.keepFor,
			REMEMBERED_WORDS.keepAtMost,
		],
		shows: hasNetworkAccess,
		Body: RememberedAddressesCard,
	},
	{
		id: "test-machines",
		words: (view, device) => [
			translate("Test machines"),
			translate("Test hosts"),
			...placesOn(view, device).map((place) => kindLabel(place.kind)),
		],
		shows: offersTestHosts,
		Body: TestMachines,
	},
];

/** The cards `device` has, in order. */
export const deviceCards = (view: ViewState, device: DeviceId): readonly DeviceCard[] =>
	CARDS.filter((card) => card.shows?.(view, device) ?? true);
