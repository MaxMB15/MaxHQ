// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What happens around a vendor's usage limit on a device: whether its agents
// carry on or snooze until it resets, and the notice before a banked reset
// expires.

import { Switch } from "@/components/ui/switch";

import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { resetNoticeOptions } from "@maxhq/shared/settings/reset-notice";

import { Row, Section } from "../controls";
import { SettingPicker } from "../setting-picker";
import { deviceCardId } from "../store";
import type { DeviceCardProps } from "./card";

/** What agents on the device do once a usage limit stops them. */
export const LimitsCard = ({ name, saver, why }: DeviceCardProps) => {
	useI18n();
	const { shown, save, noteFor } = saver;
	return (
		<Section
			title={translate("Usage limits")}
			id={deviceCardId("limits")}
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
			<Row
				title={translate("Snooze at the limit")}
				sub={
					why.inbox.reason ??
					translate(
						"Agents that stop at a usage limit snooze until the limit resets, then come back."
					)
				}
				note={noteFor("snooze_at_limit")}
			>
				<Switch
					aria-label={translate("Snooze at the limit")}
					checked={shown.snooze_at_limit}
					disabled={why.inbox.off}
					onCheckedChange={(on) => void save("snooze_at_limit", { snooze_at_limit: on })}
				/>
			</Row>
		</Section>
	);
};

/** The notice before a banked Codex reset of the device's accounts expires. */
export const ResetsCard = ({ name, saver, why }: DeviceCardProps) => {
	useI18n();
	const { shown, save, noteFor } = saver;
	return (
		<Section
			title={translate("Banked resets")}
			id={deviceCardId("resets")}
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
		</Section>
	);
};
