// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Resources card of a device's tab: when an idle agent's CLI stops, how
// much memory and history agents get, and on some devices when agents keep
// it awake.

import {
	filledAgentLimits,
	idleUnderPressure,
	keepsAgentLimits,
} from "@maxhq/shared/agent-limits/settings";
import type { KeepAwake } from "@maxhq/shared/fleet/wire";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { wordingFor } from "@maxhq/shared/lib/os";
import { keepAwakeOptions, keepsAwake } from "@maxhq/shared/settings/device-settings";
import { idleReleaseOptions } from "@maxhq/shared/settings/idle-release";
import {
	historyOptions,
	memoryItemsOptions,
	NO_LIMIT_WARNING,
} from "@maxhq/shared/settings/memory";
import { savePart } from "@maxhq/shared/settings/use-device-save";

import { AgentLimitRows, AgentMemoryUsage } from "../agent-limits";
import { Part as CardPart, Row, Section } from "../controls";
import { SettingPicker } from "../setting-picker";
import { deviceCardId } from "../store";
import type { DeviceCardProps } from "./card";

/** What the agents on the device may use. */
export const ResourcesCard = ({ device, name, os, live, view, saver, why }: DeviceCardProps) => {
	useI18n();
	const { shown, save, noteFor } = saver;
	// Whether the device's maxd answers memory pressure, which shortens the idle time.
	const limitsShown = keepsAgentLimits(view, device);
	// The Sleep part's words name this device's system, not the app's.
	const wording = { context: wordingFor(os) };
	return (
		<Section title={translate("Resources")} id={deviceCardId("resources")}>
			<CardPart
				title={translate("Idle agents")}
				label={translate("Idle agents on {{name}}", { name: name })}
				hint={translate("1 hour by default")}
			>
				<Row
					title={translate("Stop idle CLIs after")}
					sub={
						why.idle.reason ??
						[
							translate(
								"maxd stops the CLI of an agent idle this long to free its memory. The agent stays as it is and starts again with your next message."
							),
							...(limitsShown && shown.agent_limits.memory_mode !== "off"
								? [idleUnderPressure()]
								: []),
						].join(" ")
					}
					note={noteFor("idle_release_minutes")}
				>
					<SettingPicker
						label={translate("Stop idle CLIs after")}
						value={String(shown.idle_release_minutes)}
						options={idleReleaseOptions(shown.idle_release_minutes)}
						onChange={(minutes) =>
							void save("idle_release_minutes", {
								idle_release_minutes: Number(minutes),
							})
						}
						disabled={why.idle.off}
					/>
				</Row>
			</CardPart>
			<CardPart
				title={translate("Memory")}
				label={translate("Memory on {{name}}", { name: name })}
				hint={translate("256 items and 256 MB per agent by default")}
			>
				<AgentLimitRows
					name={name}
					os={os}
					limits={filledAgentLimits(shown.agent_limits)}
					why={why.agentLimits}
					capsUnavailable={
						view.tables.device.get(device)?.limits?.caps_unavailable ?? null
					}
					cores={view.tables.device.get(device)?.limits?.cores || null}
					saver={savePart(saver, "agent_limits")}
				/>
				<AgentMemoryUsage
					device={device}
					name={name}
					capGib={shown.agent_limits.memory_cap_gib ?? null}
				/>
				<Row
					title={translate("Recent items kept in memory per agent")}
					sub={
						why.memory.reason ??
						translate(
							"maxd keeps this many of each agent's newest items in memory, and the rest on disk until a client scrolls back. More uses more memory per agent."
						)
					}
					note={noteFor("memory_items")}
				>
					<SettingPicker
						label={translate("Recent items kept in memory per agent")}
						value={String(shown.memory_items)}
						options={memoryItemsOptions(shown.memory_items)}
						onChange={(items) =>
							void save("memory_items", { memory_items: Number(items) })
						}
						disabled={why.memory.off}
					/>
				</Row>
				<Row
					title={translate("History kept per agent")}
					sub={
						why.memory.reason ?? (
							<>
								{translate(
									"Past this, an agent's oldest items leave its timeline on this device. They stay in the agent's own history."
								)}
								{shown.history_mib === 0 ? (
									<span className="block text-status-busy-text">
										{NO_LIMIT_WARNING}
									</span>
								) : null}
							</>
						)
					}
					note={noteFor("history_mib")}
				>
					<SettingPicker
						label={translate("History kept per agent")}
						value={String(shown.history_mib)}
						options={historyOptions(shown.history_mib)}
						wrapDetails
						onChange={(mib) => void save("history_mib", { history_mib: Number(mib) })}
						disabled={why.memory.off}
					/>
				</Row>
			</CardPart>
			{keepsAwake(view, device) ? (
				<CardPart
					title={translate("Sleep")}
					label={translate("Sleep settings for {{name}}", { name: name })}
					hint={translate("On the charger by default")}
				>
					<Row
						title={translate("Keep this Mac awake", wording)}
						sub={translate(
							"A sleeping Mac stops maxd, so your phone, webhooks and scheduled tasks can't reach it. The display still turns off. Closing the lid still sleeps the Mac.",
							wording
						)}
						note={noteFor("keep_awake")}
					>
						<SettingPicker
							label={translate("Keep awake")}
							value={shown.keep_awake}
							options={keepAwakeOptions(os)}
							wrapDetails
							onChange={(mode) =>
								void save("keep_awake", { keep_awake: mode as KeepAwake })
							}
							disabled={!live}
						/>
					</Row>
				</CardPart>
			) : null}
		</Section>
	);
};
