// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The cards a device's tab has, in order, with the words Settings search
// finds each by. The guide's map reads the same list.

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

import { cleanUpTerms } from "../clean-up";
import { gitlabContainersTerms } from "../gitlab-containers";
import { gitlabReadsTerms } from "../gitlab-reads";
import { pictureTerms } from "../picture-fit";
import { savedFilesTerms } from "../saved-files";
import { windowsShellTerms } from "../windows-shell";
import { worktreeTerms } from "../worktree-settings";

/** A card on a device's tab, as Settings search sees it. */
export type DeviceCard = {
	readonly id: DeviceCardId;
	/** Its heading, then its controls' labels. */
	readonly terms: readonly string[];
};

/** The cards {@link DeviceSettings} shows for `device`, in order. */
export const deviceCards = (view: ViewState, device: DeviceId): readonly DeviceCard[] => {
	const record = view.tables.device.get(device);
	const cards: DeviceCard[] = [
		{
			id: "connection",
			terms: [
				translate("Connection"),
				...connectionFacts(view, device).map((fact) => fact.label),
				translate("Address for the phone"),
			],
		},
		{
			id: "new-agents",
			terms: [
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
				translate("Usage limits"),
				translate("Claude Code agents continue"),
				translate("Codex agents continue"),
				translate("Continue after the limit"),
				translate("Banked resets"),
				translate("Notice before one expires"),
				translate("Placement"),
				translate("New agents you don't place"),
				translate("Agents that move here"),
				translate("Memory for a moved agent"),
				translate("Disk for a moved agent"),
				translate("CPU for a moved agent"),
				translate("Folder for new checkouts"),
			],
		},
		{ id: "worktrees", terms: worktreeTerms() },
		{ id: "clean-up", terms: cleanUpTerms() },
		{ id: "saved-files", terms: savedFilesTerms() },
		{
			id: "inbox",
			terms: [
				translate("Inbox"),
				translate("Auto-settle after"),
				translate("Snooze at the limit"),
				translate("Agent status"),
				translate("Background commands it didn't mark"),
				REPEAT_ALERT_WORDS.group,
				REPEAT_ALERT_WORDS.quiet,
				WORKFLOW_QUIET_WORDS.group,
				WORKFLOW_QUIET_WORDS.quiet,
				...(runsChatgpt(view, device) ? [CHATGPT_WORDS.group, CHATGPT_WORDS.label] : []),
			],
		},
		{
			id: "resources",
			terms: [
				translate("Resources"),
				translate("Idle agents"),
				translate("Stop idle CLIs after"),
				translate("Memory"),
				translate("Memory mode"),
				translate("Also cap agents at"),
				...(record?.os === "linux" ? [translate("Also cap agents' CPU at")] : []),
				translate("Recent items kept in memory per agent"),
				translate("History kept per agent"),
				...(keepsAwake(view, device)
					? [
							translate("Sleep"),
							translate("Keep this Mac awake", { context: wordingFor(record?.os) }),
						]
					: []),
			],
		},
		{ id: "pictures", terms: pictureTerms() },
		{
			id: "terminals",
			terms: [
				translate("Terminals"),
				translate("Shell integration"),
				...(picksWindowsShell(view, device) ? windowsShellTerms() : []),
			],
		},
		{
			id: "setup-tokens",
			terms: [translate("Claude setup-tokens"), translate("Take setup-tokens")],
		},
	];
	if (record?.workspace_host) {
		cards.push({
			id: "workspaces",
			terms: [translate("New workspaces"), translate("Network"), translate("Storage pool")],
		});
	}
	if (offersSkills(view, device)) {
		cards.push({
			id: "library",
			terms: [translate("Skill library"), translate("Holds the skill library")],
		});
	}
	if (view.tables.network_access.get(device)) {
		cards.push({
			id: "network",
			terms: [
				translate("Network access"),
				translate("Port"),
				translate("Addresses for phones"),
				REMEMBERED_WORDS.group,
				REMEMBERED_WORDS.keepFor,
				REMEMBERED_WORDS.keepAtMost,
			],
		});
	}
	if (gitlabSignIns(view).some((signIn) => signIn.device === device)) {
		cards.push({ id: "gitlab-reads", terms: gitlabReadsTerms() });
	}
	// A device that makes workspaces makes containers for GitLab projects
	// too, with or without a sign-in there.
	if (record?.workspace_host) {
		cards.push({ id: "gitlab-containers", terms: gitlabContainersTerms() });
	}
	if (offersTestHosts(view, device)) {
		cards.push({
			id: "test-machines",
			terms: [
				translate("Test machines"),
				translate("Test hosts"),
				...placesOn(view, device).map((place) => kindLabel(place.kind)),
			],
		});
	}
	return cards;
};
