// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Inbox card of a device's tab: when its idle agents settle, whether
// they snooze at a usage limit, what commands they left running count as,
// how long repeated alerts and workflow runs stay quiet, and whether the
// ChatGPT app's Codex sessions show.

import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

import { t as translate, useI18n } from "@maxhq/shared/i18n";
import {
	CHATGPT_WORDS,
	knowsChatgptSessions,
	runsChatgpt,
} from "@maxhq/shared/settings/chatgpt-sessions";
import { RANGES } from "@maxhq/shared/settings/custom-number";
import { parseSettleDays } from "@maxhq/shared/settings/inbox";
import {
	DEFAULT_REPEAT_MINUTES,
	REPEAT_ALERT_WORDS,
	repeatAlertOptions,
	repeatInRange,
} from "@maxhq/shared/settings/repeat-alerts";
import { UNMARKED_WORK_OPTIONS, unmarkedWorkHint } from "@maxhq/shared/settings/unmarked-work";
import {
	DEFAULT_QUIET_MINUTES,
	quietInRange,
	WORKFLOW_QUIET_WORDS,
	workflowQuietOptions,
} from "@maxhq/shared/settings/workflow-quiet";

import { Part as CardPart, Row, Section, SEG, SEG_ITEM } from "../controls";
import { NumberField } from "../number-field";
import { PresetPick, ResetRow } from "../preset-pick";
import { deviceCardId } from "../store";
import type { DeviceCardProps } from "./card";

/** When agents on the device settle, snooze and alert. */
export const InboxCard = ({ device, name, view, saver, why }: DeviceCardProps) => {
	useI18n();
	const { shown, save, reject, noteFor } = saver;
	return (
		<Section
			title={translate("Inbox")}
			id={deviceCardId("inbox")}
			label={translate("Inbox settings for {{name}}", { name: name })}
			hint={translate("Idle agents settle after 5 days by default")}
		>
			<Row
				title={translate("Auto-settle after")}
				sub={
					why.inbox.reason ??
					translate(
						"Agents here with no activity for this many days settle on their own, and any new activity brings them back. 0 never settles them."
					)
				}
				note={noteFor("auto_settle_days")}
			>
				<NumberField
					label={translate("Auto-settle after")}
					value={shown.auto_settle_days}
					unit={translate("days")}
					disabled={why.inbox.off}
					onCommit={(text) => {
						const parsed = parseSettleDays(text);
						if (parsed.ok)
							void save("auto_settle_days", {
								auto_settle_days: parsed.days,
							});
						else reject("auto_settle_days", parsed.reason);
						return parsed.ok;
					}}
					onRevert={() => reject("auto_settle_days", null)}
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
			<CardPart
				title={translate("Agent status")}
				label={translate("Agent status on {{name}}", { name: name })}
				hint={translate("Left running by default")}
			>
				<Row
					title={translate("Background commands it didn't mark")}
					sub={why.unmarked.reason ?? unmarkedWorkHint(shown.unmarked_work)}
					note={noteFor("unmarked_work")}
				>
					<div
						role="group"
						aria-label={translate("Background commands it didn't mark")}
						className={SEG}
					>
						{UNMARKED_WORK_OPTIONS.map((option) => (
							<button
								key={option.value}
								type="button"
								aria-pressed={shown.unmarked_work === option.value}
								className={cn(
									SEG_ITEM,
									"disabled:cursor-default disabled:opacity-60"
								)}
								disabled={why.unmarked.off}
								onClick={() =>
									void save("unmarked_work", {
										unmarked_work: option.value,
									})
								}
							>
								{option.label}
							</button>
						))}
					</div>
				</Row>
			</CardPart>
			<CardPart
				title={REPEAT_ALERT_WORDS.group}
				label={translate("Repeated alerts on {{name}}", { name: name })}
				hint={REPEAT_ALERT_WORDS.hint}
			>
				<Row
					title={REPEAT_ALERT_WORDS.quiet}
					sub={why.repeatAlerts.reason ?? REPEAT_ALERT_WORDS.quietHint}
					note={noteFor("repeat_alert_minutes")}
				>
					<PresetPick
						label={REPEAT_ALERT_WORDS.quiet}
						value={shown.repeat_alert_minutes}
						options={repeatAlertOptions(shown.repeat_alert_minutes)}
						range={RANGES.repeatAlert}
						onPick={(value) =>
							void save("repeat_alert_minutes", {
								repeat_alert_minutes: repeatInRange(value),
							})
						}
						disabled={why.repeatAlerts.off}
					/>
				</Row>
				<ResetRow
					disabled={
						why.repeatAlerts.off ||
						shown.repeat_alert_minutes === DEFAULT_REPEAT_MINUTES
					}
					onReset={() =>
						void save("repeat_alert_minutes", {
							repeat_alert_minutes: DEFAULT_REPEAT_MINUTES,
						})
					}
				/>
			</CardPart>
			<CardPart
				title={WORKFLOW_QUIET_WORDS.group}
				label={translate("Workflow runs on {{name}}", { name: name })}
				hint={WORKFLOW_QUIET_WORDS.hint}
			>
				<Row
					title={WORKFLOW_QUIET_WORDS.quiet}
					sub={why.workflowQuiet.reason ?? WORKFLOW_QUIET_WORDS.quietHint}
					note={noteFor("workflow_quiet_minutes")}
				>
					<PresetPick
						label={WORKFLOW_QUIET_WORDS.quiet}
						value={shown.workflow_quiet_minutes}
						options={workflowQuietOptions(shown.workflow_quiet_minutes)}
						range={RANGES.workflowQuiet}
						onPick={(value) =>
							void save("workflow_quiet_minutes", {
								workflow_quiet_minutes: quietInRange(value),
							})
						}
						disabled={why.workflowQuiet.off}
					/>
				</Row>
				<ResetRow
					disabled={
						why.workflowQuiet.off ||
						shown.workflow_quiet_minutes === DEFAULT_QUIET_MINUTES
					}
					onReset={() =>
						void save("workflow_quiet_minutes", {
							workflow_quiet_minutes: DEFAULT_QUIET_MINUTES,
						})
					}
				/>
			</CardPart>
			{runsChatgpt(view, device) ? (
				<CardPart
					title={CHATGPT_WORDS.group}
					label={translate("Sessions outside MaxHQ on {{name}}", { name: name })}
					hint={translate("On by default")}
				>
					<Row
						title={CHATGPT_WORDS.label}
						sub={why.chatgpt.reason ?? CHATGPT_WORDS.sub}
						note={noteFor("chatgpt_sessions")}
					>
						<Switch
							aria-label={CHATGPT_WORDS.label}
							checked={knowsChatgptSessions(view, device) && shown.chatgpt_sessions}
							disabled={why.chatgpt.off}
							onCheckedChange={(on) =>
								void save("chatgpt_sessions", { chatgpt_sessions: on })
							}
						/>
					</Row>
				</CardPart>
			) : null}
		</Section>
	);
};
