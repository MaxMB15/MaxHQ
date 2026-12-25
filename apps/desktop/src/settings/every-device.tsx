// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Four settings every device has show on the page instead of the device's
// tab, a row for each device: whether its agents read other agents and what
// happens when one needs access it doesn't have, and whether its Claude
// agents use claude.ai pages, in Permissions, whether it reads Cursor
// usage, in Accounts, and whether the sidebar lists every folder there, in
// Projects.

import type { ReactNode } from "react";

import { useServices, useViewOf } from "@/app/services";
import { Switch } from "@/components/ui/switch";

import type { DeviceId, MissingAccess } from "@maxhq/shared/bindings";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { useNow } from "@maxhq/shared/lib/clock";
import { accountDevices } from "@maxhq/shared/settings/accounts";
import { knowsClaudeArtifacts } from "@maxhq/shared/settings/claude-artifacts";
import {
	cursorUsageText,
	readsCursorUsage,
	settingsWhy,
	type SettingsWhy,
} from "@maxhq/shared/settings/device-settings";
import { EVERY_PROJECT_WORDS, knowsEveryProject } from "@maxhq/shared/settings/every-project";
import {
	knowsMissingAccess,
	MISSING_ACCESS,
	missingAccessTitle,
} from "@maxhq/shared/settings/missing-access";
import { knowsReadRights } from "@maxhq/shared/settings/read-rights";
import {
	type DeviceSave,
	type SettingPath,
	useDeviceSave,
} from "@maxhq/shared/settings/use-device-save";
import { deviceLive } from "@maxhq/shared/test-hosts/place";
import type { EntityKind, ViewState } from "@maxhq/shared/view/replica";

import { Row, Section } from "./controls";
import { SettingPicker } from "./setting-picker";

/** The tables the page's rows for every device read. */
const EVERY_DEVICE: readonly EntityKind[] = ["device", "device_settings", "device_link", "network"];

/**
 * A device's row in a card about one setting on every device: its name, why
 * the setting can't change there, if it can't, and the control `children`
 * draws.
 */
const DeviceRow = ({
	device,
	name,
	view,
	at,
	part,
	children,
}: {
	device: DeviceId;
	name: string;
	view: ViewState;
	/** The setting, whose note the row shows. */
	at: SettingPath;
	/** The part of the settings that says whether it can change. */
	part: keyof SettingsWhy;
	children: (saver: DeviceSave, off: boolean) => ReactNode;
}) => {
	useI18n();
	const { source } = useServices();
	const now = useNow(5000);
	const saver = useDeviceSave(source, view, device);
	const why = settingsWhy(view, device, name, deviceLive(view, device, now))[part];
	return (
		<Row title={<span className="selectable">{name}</span>} sub={why} note={saver.noteFor(at)}>
			{children(saver, why !== null)}
		</Row>
	);
};

/** The Other agents card's labels, for the settings search. */
export const OTHER_AGENTS_TERMS: readonly string[] = [
	"Agents can read other agents",
	"When an agent needs access it doesn't have",
	"Ask me",
	"Refuse",
];

/**
 * The Other agents card: whether agents on each device read other agents,
 * and whether each device's `maxd` asks you when an agent needs access it
 * doesn't have or refuses the call.
 */
export const OtherAgentsCard = () => {
	useI18n();
	const view = useViewOf(EVERY_DEVICE);
	const devices = accountDevices(view);
	return (
		<Section title={translate("Other agents")} hint={translate("Reading on by default")}>
			<Row
				title={translate("Agents can read other agents")}
				sub={
					<>
						{translate(
							"Any agent can list and read any other agent's conversation, which may hold code, paths and command output. Off lets agents read only the agents you attach or quote. Starting, messaging or stopping agents still needs your permission."
						)}
						<span className="mt-1 block">
							{translate(
								"If a device may be compromised, remove it at the end of its page in the sidebar's Devices, which cuts its link on every device."
							)}
						</span>
					</>
				}
			/>
			{devices.map(({ device, name }) => (
				<DeviceRow
					key={device}
					device={device}
					name={name}
					view={view}
					at="read_other_agents"
					part="reads"
				>
					{({ shown, save }, off) => (
						<Switch
							aria-label={translate("{{value1}} on {{name}}", {
								value1: translate("Agents can read other agents"),
								name,
							})}
							checked={knowsReadRights(view, device) && shown.read_other_agents}
							disabled={off}
							onCheckedChange={(on) =>
								void save("read_other_agents", { read_other_agents: on })
							}
						/>
					)}
				</DeviceRow>
			))}
			<Row
				title={missingAccessTitle()}
				sub={translate(
					"A test device, starting an agent, or reaching an agent its access doesn't cover. Ask me is the default."
				)}
			/>
			{devices.map(({ device, name }) => (
				<DeviceRow
					key={device}
					device={device}
					name={name}
					view={view}
					at="missing_access"
					part="access"
				>
					{({ shown, save }, off) => (
						<SettingPicker
							label={translate("{{value1}} on {{name}}", {
								value1: missingAccessTitle(),
								name,
							})}
							value={
								knowsMissingAccess(view, device) ? shown.missing_access : "refuse"
							}
							options={MISSING_ACCESS}
							wrapDetails
							disabled={off}
							onChange={(value) =>
								void save("missing_access", {
									missing_access: value as MissingAccess,
								})
							}
						/>
					)}
				</DeviceRow>
			))}
		</Section>
	);
};

/** The claude.ai pages card's labels, for the settings search. */
export const CLAUDE_ARTIFACTS_TERMS: readonly string[] = [
	"Claude agents can use claude.ai artifacts",
];

/** The claude.ai pages card: whether Claude agents on each device use Claude Code's Artifacts tools. */
export const ClaudeArtifactsCard = () => {
	useI18n();
	const view = useViewOf(EVERY_DEVICE);
	return (
		<Section title={translate("claude.ai pages")} hint={translate("On by default")}>
			<Row
				title={translate("Claude agents can use claude.ai artifacts")}
				sub={translate(
					"Claude Code can publish pages to your claude.ai account, read pages you or others share, and change their data and comments. It asks you before it reads someone else's page, deletes one or changes who can open it. Off removes these tools from Claude agents on this device. Agents pick up a change when their CLI next starts."
				)}
			/>
			{accountDevices(view).map(({ device, name }) => (
				<DeviceRow
					key={device}
					device={device}
					name={name}
					view={view}
					at="claude_artifacts"
					part="artifacts"
				>
					{({ shown, save }, off) => (
						<Switch
							aria-label={translate("{{value1}} on {{name}}", {
								value1: translate("Claude agents can use claude.ai artifacts"),
								name,
							})}
							checked={knowsClaudeArtifacts(view, device) && shown.claude_artifacts}
							disabled={off}
							onCheckedChange={(on) =>
								void save("claude_artifacts", { claude_artifacts: on })
							}
						/>
					)}
				</DeviceRow>
			))}
		</Section>
	);
};

/** The Cursor usage card's labels, for the settings search. */
export const CURSOR_USAGE_TERMS: readonly string[] = ["Enable Cursor usage"];

/**
 * The Cursor usage card, a row for each device whose `maxd` reads the
 * Cursor CLI's login: a Mac, or a Linux or Windows device on a `maxd` that
 * reads it there. Nothing shows without one.
 */
export const CursorUsageCard = () => {
	useI18n();
	const view = useViewOf(EVERY_DEVICE);
	const readers = accountDevices(view).filter(({ device }) => readsCursorUsage(view, device));
	if (readers.length === 0) return null;
	const text = cursorUsageText(readers.map(({ device }) => view.tables.device.get(device)?.os));
	return (
		<Section title={translate("Cursor usage")} hint={text.hint}>
			<Row title={translate("Enable Cursor usage")} sub={text.sub} />
			{readers.map(({ device, name }) => (
				<DeviceRow
					key={device}
					device={device}
					name={name}
					view={view}
					at="cursor_usage"
					part="offline"
				>
					{({ shown, save }, off) => (
						<Switch
							aria-label={translate("{{value1}} on {{name}}", {
								value1: translate("Enable Cursor usage"),
								name,
							})}
							checked={shown.cursor_usage}
							disabled={off}
							onCheckedChange={(on) =>
								void save("cursor_usage", { cursor_usage: on })
							}
						/>
					)}
				</DeviceRow>
			))}
		</Section>
	);
};

/** Which projects the sidebar lists, for each device, at the end of the Projects card. */
export const EveryProjectRows = () => {
	useI18n();
	const view = useViewOf(EVERY_DEVICE);
	return (
		<>
			<Row title={EVERY_PROJECT_WORDS.label} sub={EVERY_PROJECT_WORDS.sub} />
			{accountDevices(view).map(({ device, name }) => (
				<DeviceRow
					key={device}
					device={device}
					name={name}
					view={view}
					at="every_project"
					part="projects"
				>
					{({ shown, save }, off) => (
						<Switch
							aria-label={translate("{{value1}} on {{name}}", {
								value1: EVERY_PROJECT_WORDS.label,
								name,
							})}
							checked={!knowsEveryProject(view, device) || shown.every_project}
							disabled={off}
							onCheckedChange={(on) =>
								void save("every_project", { every_project: on })
							}
						/>
					)}
				</DeviceRow>
			))}
		</>
	);
};
