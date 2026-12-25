// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The New agents card of a device's tab: the mode, effort and compaction
// agents start with, the guidance on replies, what they do at a usage
// limit, the notice before a banked reset expires, placement, and the room
// and folder for agents that move there.

import { useServices } from "@/app/services";
import { requestConfirm } from "@/components/confirm";
import { Switch } from "@/components/ui/switch";

import type { PermissionMode } from "@maxhq/shared/bindings";
import type { Placement } from "@maxhq/shared/fleet/wire";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { modeOptions } from "@maxhq/shared/new-agent/spec";
import { GUIDANCE_WORDS, knowsGuidance } from "@maxhq/shared/settings/agent-guidance";
import { PLACEMENT_OPTIONS } from "@maxhq/shared/settings/device-settings";
import { moveLimitRows, moveLimitsHint, takesWork } from "@maxhq/shared/settings/move-limits";
import { fullAccessQuestion, osDefaultNote } from "@maxhq/shared/settings/permission";
import { resetNoticeOptions } from "@maxhq/shared/settings/reset-notice";

import { pickMode } from "../auto-consent";
import { CheckoutFolderRow } from "../checkout-folder";
import { Part as CardPart, Row, Section } from "../controls";
import { CompactAtDefaultRows, EffortDefaultRows } from "../effort-defaults";
import { NoSandboxNote } from "../no-sandbox-note";
import { SettingPicker } from "../setting-picker";
import { deviceCardId } from "../store";
import type { DeviceCardProps } from "./card";

/** What agents that start on the device, or move there, get. */
export const NewAgentsCard = ({ device, name, os, live, view, saver, why }: DeviceCardProps) => {
	useI18n();
	const { shown, save, noteFor } = saver;
	const services = useServices();
	const pickDefault = async (mode: PermissionMode) => {
		if (mode === shown.default_permission) return;
		if (mode === "full_access" && !(await requestConfirm(services, fullAccessQuestion(name))))
			return;
		pickMode(
			services,
			mode,
			() => void save("default_permission", { default_permission: mode })
		);
	};
	return (
		<Section
			title={translate("New agents")}
			id={deviceCardId("new-agents")}
			label={translate("Settings for {{name}}", { name: name })}
			hint={osDefaultNote(os)}
		>
			<Row
				title={translate("Default mode")}
				sub={translate(
					"New agents here start in this mode unless you pick another. Running agents keep theirs."
				)}
				note={noteFor("default_permission")}
			>
				<SettingPicker
					label={translate("Mode")}
					value={shown.default_permission}
					options={modeOptions(undefined)}
					onChange={(picked) => void pickDefault(picked as PermissionMode)}
					disabled={!live}
				/>
			</Row>
			<NoSandboxNote os={os} className="border-t border-sidebar-border px-4 py-2.5" />
			<EffortDefaultRows
				view={view}
				device={device}
				why={why.effort}
				shown={shown}
				noteFor={noteFor}
				onSave={(at, change) => void save(at, change)}
			/>
			<CompactAtDefaultRows
				why={why.compactAt}
				shown={shown}
				noteFor={noteFor}
				onSave={(at, change) => void save(at, change)}
			/>
			<CardPart
				title={GUIDANCE_WORDS.group}
				label={translate("Replies on {{name}}", { name: name })}
				hint={translate("On by default")}
			>
				<Row
					title={GUIDANCE_WORDS.label}
					sub={why.guidance.reason ?? GUIDANCE_WORDS.sub}
					note={noteFor("agent_guidance")}
				>
					<Switch
						aria-label={GUIDANCE_WORDS.label}
						checked={knowsGuidance(view, device) && shown.agent_guidance}
						disabled={why.guidance.off}
						onCheckedChange={(on) =>
							void save("agent_guidance", { agent_guidance: on })
						}
					/>
				</Row>
			</CardPart>
			<CardPart
				title={translate("Usage limits")}
				label={translate("Usage limits on {{name}}", { name: name })}
				hint={translate("Off by default")}
			>
				<Row
					title={translate("Claude Code agents continue")}
					sub={
						why.limits.reason ??
						translate(
							"An agent that a usage limit stops mid-turn gets a message to carry on once the limit resets. This sets the default for agents here. Turn it on or off for one agent from its menu in the sidebar."
						)
					}
					note={noteFor("continue_claude_at_limit")}
				>
					<Switch
						aria-label={translate("Claude Code agents continue after the limit")}
						checked={shown.continue_claude_at_limit}
						disabled={why.limits.off}
						onCheckedChange={(on) =>
							void save("continue_claude_at_limit", {
								continue_claude_at_limit: on,
							})
						}
					/>
				</Row>
				<Row
					title={translate("Codex agents continue")}
					sub={
						why.limits.reason ??
						translate(
							"The same for Codex. Cursor agents wait for you, since Cursor doesn't say when a limit resets."
						)
					}
					note={noteFor("continue_codex_at_limit")}
				>
					<Switch
						aria-label={translate("Codex agents continue after the limit")}
						checked={shown.continue_codex_at_limit}
						disabled={why.limits.off}
						onCheckedChange={(on) =>
							void save("continue_codex_at_limit", {
								continue_codex_at_limit: on,
							})
						}
					/>
				</Row>
			</CardPart>
			<CardPart
				title={translate("Banked resets")}
				label={translate("Banked resets on {{name}}", { name: name })}
				hint={translate("1 day before by default")}
			>
				<Row
					title={translate("Notice before one expires")}
					sub={
						why.resetNotice.reason ??
						translate(
							"{{name}} tells you before a banked Codex reset of one of its accounts expires, in the bell and on your phones, even while the app is closed.",
							{ name: name }
						)
					}
					note={noteFor("reset_notice_hours")}
				>
					<SettingPicker
						label={translate("Notice before one expires")}
						value={String(shown.reset_notice_hours)}
						options={resetNoticeOptions(shown.reset_notice_hours)}
						onChange={(hours) =>
							void save("reset_notice_hours", {
								reset_notice_hours: Number(hours),
							})
						}
						disabled={why.resetNotice.off}
					/>
				</Row>
			</CardPart>
			<CardPart
				title={translate("Placement")}
				label={translate("Placement for {{name}}", { name: name })}
				hint={translate("Normal by default")}
			>
				<Row
					title={translate("New agents you don't place")}
					sub={translate(
						"When more than one device could run a new agent, MaxHQ picks the one with the most free CPU and memory. Prefer makes {{name}} count twice.",
						{ name: name }
					)}
					note={noteFor("placement")}
				>
					<SettingPicker
						label={translate("Placement")}
						value={shown.placement}
						options={PLACEMENT_OPTIONS}
						onChange={(placement) =>
							void save("placement", { placement: placement as Placement })
						}
						disabled={!live}
					/>
				</Row>
			</CardPart>
			<CardPart
				title={translate("Agents that move here")}
				label={translate("Room for agents that move to {{name}}", { name })}
			>
				<Row
					title={translate("Room an agent needs")}
					sub={why.moves.reason ?? moveLimitsHint(name)}
				/>
				{moveLimitRows(shown.move_limits, takesWork(view, device)).map((row) => (
					<Row key={row.key} title={row.label} note={noteFor(`move_limits.${row.key}`)}>
						<SettingPicker
							label={row.label}
							value={String(shown.move_limits[row.key])}
							options={row.options}
							onChange={(value) =>
								void save(`move_limits.${row.key}`, {
									move_limits: {
										...shown.move_limits,
										[row.key]: Number(value),
									},
								})
							}
							disabled={why.moves.off}
						/>
					</Row>
				))}
				<CheckoutFolderRow
					device={device}
					kept={shown.checkout_folder ?? null}
					why={why.checkouts}
					note={noteFor("checkout_folder")}
					onSave={(checkout_folder) => void save("checkout_folder", { checkout_folder })}
				/>
			</CardPart>
		</Section>
	);
};
