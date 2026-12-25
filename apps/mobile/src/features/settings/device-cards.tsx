// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The cards of a device's settings that every device has, and the ones
// only some devices get, as the desktop shows them: the mode and effort new
// agents start at, the inbox, usage limits, banked resets, what happens when
// an agent needs access it doesn't have, placement, idle agents, memory,
// setup-tokens, sleep, Cursor usage, new workspaces and the skill library.
// Each saves all of the device's settings with its part changed.

import { useI18n } from "@maxhq/shared/i18n";

import {
	agentLimitsOf,
	coreCapOptions,
	idleUnderPressure,
	keepsAgentLimits,
	memoryCapDetail,
	memoryCapFrom,
	memoryCapOptions,
	memoryModeDetail,
	memoryModeOptions,
} from "@maxhq/shared/agent-limits/settings";
import type {
	MemoryMode,
	MissingAccess,
	PermissionMode,
	UnmarkedWork,
} from "@maxhq/shared/bindings";
import type { KeepAwake, Placement } from "@maxhq/shared/fleet/wire";
import { wordingFor } from "@maxhq/shared/lib/os";
import { modeOptions } from "@maxhq/shared/new-agent/spec";
import { GUIDANCE_WORDS, knowsGuidance } from "@maxhq/shared/settings/agent-guidance";
import { CHATGPT_WORDS, knowsChatgptSessions } from "@maxhq/shared/settings/chatgpt-sessions";
import { AUTO_QUESTION, whenModeAllowed } from "@maxhq/shared/settings/auto-mode";
import {
	cursorUsageText,
	keepAwakeOptions,
	nameOptions,
	PLACEMENT_OPTIONS,
} from "@maxhq/shared/settings/device-settings";
import { idleReleaseOptions } from "@maxhq/shared/settings/idle-release";
import { parseSettleDays } from "@maxhq/shared/settings/inbox";
import { MISSING_ACCESS, missingAccessTitle } from "@maxhq/shared/settings/missing-access";
import { EVERY_PROJECT_WORDS, knowsEveryProject } from "@maxhq/shared/settings/every-project";
import { moveLimitRows, moveLimitsHint } from "@maxhq/shared/settings/move-limits";
import { resetNoticeOptions } from "@maxhq/shared/settings/reset-notice";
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
import {
	historyOptions,
	memoryItemsOptions,
	NO_LIMIT_WARNING,
} from "@maxhq/shared/settings/memory";
import { osDefaultNote } from "@maxhq/shared/settings/permission";
import { knowsSetupTokens, setupTokenQuestion } from "@maxhq/shared/settings/setup-tokens";
import { skillLibrary } from "@maxhq/shared/skills/library";
import { deviceName } from "@maxhq/shared/view/select";

import { useCheckoutFolder } from "@maxhq/shared/settings/use-worktrees";
import { RANGES } from "@maxhq/shared/settings/custom-number";

import { useServices } from "../../services";
import { font, size } from "../../theme";
import { Card } from "../../ui/Card";
import { confirm } from "../../ui/choose";
import { autoConsent } from "../agent/auto-consent";
import { Button } from "../../ui/Button";
import { Buttons, CardBody, Muted, useAction } from "../devices/section";
import { PresetRow } from "./custom-value";
import { CompactAtRows, EffortRows } from "./device-effort";
import { missingAccessRow } from "./device-settings";
import {
	type CardProps,
	isOff,
	NumberRow,
	type Part,
	PartNote,
	PickRow,
	SwitchRow,
} from "./device-parts";
import { memoryPanel } from "./memory-limits";
import { Box, Setting } from "./project-fields";
import { MemoryUse } from "./MemoryUse";

const askAuto = (yes: () => void) => confirm(AUTO_QUESTION, AUTO_QUESTION.action, yes);

/**
 * The desktop's line for a Windows device: Windows gives the agents' CLIs no
 * sandbox, so what an agent's mode asks first is all that stands between it
 * and the PC. Its translations sit in settings.json with the desktop's.
 */
const NO_SANDBOX =
	"Agents on Windows run without a sandbox, but they still ask for permission as their mode says.";

export const NewAgentsCard = ({ view, device, lets, why, saver }: CardProps) => {
	const { t } = useI18n();
	const { shown, save, noteFor } = saver;
	const effortOff = isOff(why.effort, lets);
	return (
		<Card title={t("New agents")} note={osDefaultNote(view.tables.device.get(device)?.os)}>
			<PickRow
				label={t("Default mode")}
				sub={
					why.offline ??
					t(
						"New agents here start in this mode unless you pick another. Running agents keep theirs."
					)
				}
				value={shown.default_permission}
				options={modeOptions(undefined)}
				off={isOff(why.offline, lets)}
				note={noteFor("mode")}
				onPick={(picked) => {
					const mode = picked as PermissionMode;
					whenModeAllowed(
						mode,
						autoConsent,
						askAuto,
						() => void save("mode", { default_permission: mode })
					);
				}}
			/>
			{wordingFor(view.tables.device.get(device)?.os) === "windows" ? (
				<CardBody>
					<Muted>{t(NO_SANDBOX)}</Muted>
				</CardBody>
			) : null}
			<EffortRows
				view={view}
				device={device}
				why={why.effort}
				off={effortOff}
				shown={shown}
				onSave={(change) => void save("effort", change)}
			/>
			<PartNote note={noteFor("effort")} />
			<CompactAtRows
				why={why.compactAt}
				off={isOff(why.compactAt, lets)}
				shown={shown}
				onSave={(change) => void save("compactAt", change)}
			/>
			<PartNote note={noteFor("compactAt")} />
		</Card>
	);
};

/** Whether new agents read the short text on writing replies you can click. */
export const GuidanceCard = ({ view, device, lets, why, saver }: CardProps) => {
	const { t } = useI18n();
	const { shown, save, noteFor } = saver;
	return (
		<Card title={GUIDANCE_WORDS.group} note={t("On by default")}>
			<SwitchRow
				label={GUIDANCE_WORDS.label}
				sub={why.guidance ?? GUIDANCE_WORDS.sub}
				value={knowsGuidance(view, device) && shown.agent_guidance}
				off={isOff(why.guidance, lets)}
				onChange={(on) => void save("guidance", { agent_guidance: on })}
			/>
			<PartNote note={noteFor("guidance")} />
		</Card>
	);
};

/** Whether the Codex sessions in the device's ChatGPT desktop app show. */
export const OutsideCard = ({ view, device, lets, why, saver }: CardProps) => {
	const { t } = useI18n();
	const { shown, save, noteFor } = saver;
	return (
		<Card title={CHATGPT_WORDS.group} note={t("On by default")}>
			<SwitchRow
				label={CHATGPT_WORDS.label}
				sub={why.chatgpt ?? CHATGPT_WORDS.sub}
				value={knowsChatgptSessions(view, device) && shown.chatgpt_sessions}
				off={isOff(why.chatgpt, lets)}
				onChange={(on) => void save("chatgpt", { chatgpt_sessions: on })}
			/>
			<PartNote note={noteFor("chatgpt")} />
		</Card>
	);
};

/** Whether the sidebar lists every folder agents run in on the device as a project. */
export const ProjectsCard = ({ view, device, lets, why, saver }: CardProps) => {
	const { t } = useI18n();
	const { shown, save, noteFor } = saver;
	return (
		<Card title={t("Projects")} note={t("Off by default")}>
			<SwitchRow
				label={EVERY_PROJECT_WORDS.label}
				sub={why.projects ?? EVERY_PROJECT_WORDS.sub}
				value={!knowsEveryProject(view, device) || shown.every_project}
				off={isOff(why.projects, lets)}
				onChange={(on) => void save("projects", { every_project: on })}
			/>
			<PartNote note={noteFor("projects")} />
		</Card>
	);
};

export const InboxCard = ({ lets, why, saver }: CardProps) => {
	const { t } = useI18n();
	const { shown, save, noteFor, reject } = saver;
	const off = isOff(why.inbox, lets);
	return (
		<Card title={t("Inbox")} note={t("Idle agents settle after 5 days by default")}>
			<NumberRow
				label={t("Auto-settle after")}
				sub={
					why.inbox ??
					t(
						"Agents here with no activity for this many days settle on their own, and any new activity brings them back. 0 never settles them."
					)
				}
				value={shown.auto_settle_days}
				unit={t("days")}
				off={off}
				onCommit={(text) => {
					const parsed = parseSettleDays(text);
					if (parsed.ok) void save("inbox", { auto_settle_days: parsed.days });
					else reject("inbox", parsed.reason);
				}}
			/>
			<SwitchRow
				label={t("Snooze at the limit")}
				sub={
					why.inbox ??
					t(
						"Agents that stop at a usage limit snooze until the limit resets, then come back."
					)
				}
				value={shown.snooze_at_limit}
				off={off}
				onChange={(on) => void save("inbox", { snooze_at_limit: on })}
			/>
			<PartNote note={noteFor("inbox")} />
		</Card>
	);
};

/** What a background command the agent didn't mark counts as once its turn ends. */
export const AgentStatusCard = ({ lets, why, saver }: CardProps) => {
	const { t } = useI18n();
	const { shown, save, noteFor } = saver;
	return (
		<Card title={t("Agent status")} note={t("Left running by default")}>
			<PickRow
				label={t("Background commands it didn't mark")}
				sub={why.unmarked ?? unmarkedWorkHint(shown.unmarked_work)}
				value={shown.unmarked_work}
				options={UNMARKED_WORK_OPTIONS.map(({ value, label }) => ({ value, label }))}
				off={isOff(why.unmarked, lets)}
				note={noteFor("unmarked")}
				onPick={(value) => void save("unmarked", { unmarked_work: value as UnmarkedWork })}
			/>
		</Card>
	);
};

/**
 * How long an alert that repeats an agent's last one stays quiet, with
 * Reset to default once it's changed.
 */
export const RepeatAlertsCard = ({ lets, why, saver }: CardProps) => {
	const { t } = useI18n();
	const { shown, save, noteFor } = saver;
	const off = isOff(why.repeatAlerts, lets);
	const pick = (minutes: number) =>
		void save("repeatAlerts", { repeat_alert_minutes: repeatInRange(minutes) });
	return (
		<Card title={REPEAT_ALERT_WORDS.group} note={REPEAT_ALERT_WORDS.hint}>
			<PresetRow
				label={REPEAT_ALERT_WORDS.quiet}
				sub={why.repeatAlerts ?? REPEAT_ALERT_WORDS.quietHint}
				value={shown.repeat_alert_minutes}
				options={repeatAlertOptions(shown.repeat_alert_minutes)}
				range={RANGES.repeatAlert}
				off={off}
				note={noteFor("repeatAlerts")}
				onSave={pick}
			/>
			{shown.repeat_alert_minutes === DEFAULT_REPEAT_MINUTES || off ? null : (
				<CardBody>
					<Buttons>
						<Button
							label={t("Reset to default")}
							small
							onPress={() => pick(DEFAULT_REPEAT_MINUTES)}
						/>
					</Buttons>
				</CardBody>
			)}
		</Card>
	);
};

/**
 * When a workflow run that may go on without its agents shows as quiet
 * rather than running, with Reset to default once it's changed.
 */
export const WorkflowQuietCard = ({ lets, why, saver }: CardProps) => {
	const { t } = useI18n();
	const { shown, save, noteFor } = saver;
	const off = isOff(why.workflowQuiet, lets);
	const pick = (minutes: number) =>
		void save("workflowQuiet", { workflow_quiet_minutes: quietInRange(minutes) });
	return (
		<Card title={WORKFLOW_QUIET_WORDS.group} note={WORKFLOW_QUIET_WORDS.hint}>
			<PresetRow
				label={WORKFLOW_QUIET_WORDS.quiet}
				sub={why.workflowQuiet ?? WORKFLOW_QUIET_WORDS.quietHint}
				value={shown.workflow_quiet_minutes}
				options={workflowQuietOptions(shown.workflow_quiet_minutes)}
				range={RANGES.workflowQuiet}
				off={off}
				note={noteFor("workflowQuiet")}
				onSave={pick}
			/>
			{shown.workflow_quiet_minutes === DEFAULT_QUIET_MINUTES || off ? null : (
				<CardBody>
					<Buttons>
						<Button
							label={t("Reset to default")}
							small
							onPress={() => pick(DEFAULT_QUIET_MINUTES)}
						/>
					</Buttons>
				</CardBody>
			)}
		</Card>
	);
};

export const LimitsCard = ({ lets, why, saver }: CardProps) => {
	const { t } = useI18n();
	const { shown, save, noteFor } = saver;
	const off = isOff(why.limits, lets);
	return (
		<Card title={t("Usage limits")} note={t("Off by default")}>
			<SwitchRow
				label={t("Claude Code agents continue")}
				sub={
					why.limits ??
					t(
						"An agent that a usage limit stops mid-turn gets a message to carry on once the limit resets. This sets the default for agents here. Turn it on or off for one agent from its menu in the sidebar."
					)
				}
				value={shown.continue_claude_at_limit}
				off={off}
				onChange={(on) => void save("limits", { continue_claude_at_limit: on })}
			/>
			<SwitchRow
				label={t("Codex agents continue")}
				sub={
					why.limits ??
					t(
						"The same for Codex. Cursor agents wait for you, since Cursor doesn't say when a limit resets."
					)
				}
				value={shown.continue_codex_at_limit}
				off={off}
				onChange={(on) => void save("limits", { continue_codex_at_limit: on })}
			/>
			<PartNote note={noteFor("limits")} />
		</Card>
	);
};

export const ResetNoticeCard = ({ name, lets, why, saver }: CardProps) => {
	const { t } = useI18n();
	const { shown, save, noteFor } = saver;
	return (
		<Card title={t("Banked resets")} note={t("1 day before by default")}>
			<PickRow
				label={t("Notice before one expires")}
				sub={
					why.resetNotice ??
					t(
						"{{name}} tells you before a banked Codex reset of one of its accounts expires, in the bell and on your phones, even while the app is closed.",
						{ name }
					)
				}
				value={String(shown.reset_notice_hours)}
				options={resetNoticeOptions(shown.reset_notice_hours)}
				off={isOff(why.resetNotice, lets)}
				note={noteFor("resetNotice")}
				onPick={(hours) => void save("resetNotice", { reset_notice_hours: Number(hours) })}
			/>
		</Card>
	);
};

/**
 * What the device's `maxd` does when an agent there needs access it
 * doesn't have: asks on a card in the agent's feed, or refuses the call.
 */
export const AccessCard = ({ view, device, lets, why, saver }: CardProps) => {
	const { t } = useI18n();
	const { shown, save, noteFor } = saver;
	const row = missingAccessRow(view, device, shown, why);
	return (
		<Card title={t("Agent access")} note={t("Ask me by default")}>
			<PickRow
				label={missingAccessTitle()}
				sub={row.sub}
				value={row.value}
				options={MISSING_ACCESS}
				off={isOff(why.access, lets)}
				note={noteFor("access")}
				onPick={(value) => void save("access", { missing_access: value as MissingAccess })}
			/>
		</Card>
	);
};

/**
 * The folder a move makes a checkout in, when an agent's project isn't on
 * the device. Empty means the folder most checkouts there are in.
 */
const CheckoutFolder = ({ lets, why, saver }: Pick<CardProps, "lets" | "why" | "saver">) => {
	const { t } = useI18n();
	const { shown, save, noteFor } = saver;
	const off = isOff(why.checkouts, lets);
	const field = useCheckoutFolder(
		shown.checkout_folder ?? null,
		(checkout_folder) => void save("checkouts", { checkout_folder })
	);
	return (
		<>
			<Setting
				label={t("Folder for new checkouts")}
				note={
					why.checkouts ??
					t(
						"When a move makes a checkout of the agent's project here, it goes in this folder. The move's card names it, and nothing is made before you approve."
					)
				}
			>
				<Box
					accessibilityLabel={t("Folder for new checkouts")}
					value={field.folder}
					onChangeText={field.type}
					placeholder={t("Where your other checkouts are")}
					returnKeyType="done"
					onSubmitEditing={field.save}
					editable={!off}
					style={{ fontFamily: font.mono, fontSize: size.meta }}
				/>
				<Buttons>
					<Button
						label={t("Save")}
						tone="primary"
						small
						disabled={off || !field.changed}
						onPress={field.save}
					/>
					<Button
						label={t("Reset to default")}
						small
						disabled={off || !field.resets}
						onPress={field.reset}
					/>
				</Buttons>
			</Setting>
			<PartNote note={noteFor("checkouts")} />
		</>
	);
};

/** How much room an agent that moves to the device needs there. */
export const MovesCard = ({ name, lets, why, saver, work }: CardProps & { work: boolean }) => {
	const { t } = useI18n();
	const { shown, save, noteFor } = saver;
	return (
		<Card title={t("Agents that move here")} note={why.moves ?? moveLimitsHint(name)}>
			{moveLimitRows(shown.move_limits, work).map((row, index) => (
				<PickRow
					key={row.key}
					label={row.label}
					sub={null}
					value={String(shown.move_limits[row.key])}
					options={row.options}
					off={isOff(why.moves, lets)}
					note={index === 0 ? noteFor("moves") : null}
					onPick={(value) =>
						void save("moves", {
							move_limits: { ...shown.move_limits, [row.key]: Number(value) },
						})
					}
				/>
			))}
			<CheckoutFolder lets={lets} why={why} saver={saver} />
		</Card>
	);
};

export const PlacementCard = ({ name, lets, why, saver }: CardProps) => {
	const { t } = useI18n();
	const { shown, save, noteFor } = saver;
	return (
		<Card title={t("Placement")} note={t("Normal by default")}>
			<PickRow
				label={t("New agents you don't place")}
				sub={
					why.offline ??
					t(
						"When more than one device could run a new agent, MaxHQ picks the one with the most free CPU and memory. Prefer makes {{name}} count twice.",
						{ name }
					)
				}
				value={shown.placement}
				options={PLACEMENT_OPTIONS}
				off={isOff(why.offline, lets)}
				note={noteFor("placement")}
				onPick={(placement) =>
					void save("placement", { placement: placement as Placement })
				}
			/>
		</Card>
	);
};

export const IdleCard = ({ view, device, lets, why, saver }: CardProps) => {
	const { t } = useI18n();
	const { shown, save, noteFor } = saver;
	// Gentle and Firm release idle agents sooner while memory is short.
	const sooner =
		keepsAgentLimits(view, device) && shown.agent_limits.memory_mode !== "off"
			? ` ${idleUnderPressure()}`
			: "";
	return (
		<Card title={t("Idle agents")} note={t("1 hour by default")}>
			<PickRow
				label={t("Stop idle CLIs after")}
				sub={
					why.idle ??
					t(
						"maxd stops the CLI of an agent idle this long to free its memory. The agent stays as it is and starts again with your next message."
					) + sooner
				}
				value={String(shown.idle_release_minutes)}
				options={idleReleaseOptions(shown.idle_release_minutes)}
				off={isOff(why.idle, lets)}
				note={noteFor("idle")}
				onPick={(minutes) => void save("idle", { idle_release_minutes: Number(minutes) })}
			/>
		</Card>
	);
};

export const MemoryCard = ({ view, device, name, lets, why, saver }: CardProps) => {
	const { t } = useI18n();
	const { shown, save, noteFor } = saver;
	const off = isOff(why.memory, lets);
	// The choices as shown, with the defaults for any the device leaves out.
	const limits = { ...agentLimitsOf(view, device), ...shown.agent_limits };
	const limitsOff = isOff(why.agentLimits, lets);
	const saveLimits = (part: Part, change: Partial<typeof limits>) =>
		void save(part, { agent_limits: { ...limits, ...change } });
	const panel = keepsAgentLimits(view, device) ? memoryPanel(view, device, name) : null;
	return (
		<Card title={t("Memory")} note={t("256 items and 256 MB per agent by default")}>
			<PickRow
				label={t("When {{name}} runs short of memory", { name })}
				sub={why.agentLimits ?? memoryModeDetail(limits.memory_mode)}
				value={limits.memory_mode}
				options={memoryModeOptions()}
				off={limitsOff}
				note={noteFor("memoryMode")}
				onPick={(mode) => saveLimits("memoryMode", { memory_mode: mode as MemoryMode })}
			/>
			<PickRow
				label={t("Also cap agents at")}
				sub={why.agentLimits ?? memoryCapDetail()}
				value={String(limits.memory_cap_gib ?? 0)}
				options={memoryCapOptions(limits.memory_cap_gib)}
				off={limitsOff}
				note={noteFor("memoryCap")}
				onPick={(gib) => saveLimits("memoryCap", { memory_cap_gib: memoryCapFrom(gib) })}
			/>
			{view.tables.device.get(device)?.os === "linux" ? (
				<PickRow
					label={t("Also cap agents' CPU at")}
					sub={why.agentLimits ?? t("Agents together use at most this many cores.")}
					value={String(limits.cores ?? 0)}
					options={coreCapOptions(
						limits.cores,
						view.tables.device.get(device)?.limits?.cores || null
					)}
					off={limitsOff}
					note={noteFor("cores")}
					onPick={(count) => saveLimits("cores", { cores: Number(count) || null })}
				/>
			) : null}
			{panel ? <MemoryUse panel={panel} /> : null}
			<PickRow
				label={t("Recent items kept in memory per agent")}
				sub={
					why.memory ??
					t(
						"maxd keeps this many of each agent's newest items in memory, and the rest on disk until a client scrolls back. More uses more memory per agent."
					)
				}
				value={String(shown.memory_items)}
				options={memoryItemsOptions(shown.memory_items)}
				off={off}
				note={noteFor("memory")}
				onPick={(items) => void save("memory", { memory_items: Number(items) })}
			/>
			<PickRow
				label={t("History kept per agent")}
				sub={
					why.memory ??
					t(
						"Past this, an agent's oldest items leave its timeline on this device. They stay in the agent's own history."
					)
				}
				warn={why.memory === null && shown.history_mib === 0 ? NO_LIMIT_WARNING : null}
				value={String(shown.history_mib)}
				options={historyOptions(shown.history_mib)}
				off={off}
				note={noteFor("history")}
				onPick={(mib) => void save("history", { history_mib: Number(mib) })}
			/>
		</Card>
	);
};

export const SetupTokensCard = ({ view, device, name, lets, why, saver }: CardProps) => {
	const { t } = useI18n();
	const { shown, save, noteFor } = saver;
	// Turning setup-tokens on says what that means first.
	const take = (on: boolean) => {
		if (!on) {
			void save("tokens", { claude_setup_token: false });
			return;
		}
		const question = setupTokenQuestion(name);
		confirm(question, question.action, () => void save("tokens", { claude_setup_token: true }));
	};
	return (
		<Card title={t("Claude setup-tokens")} note={t("Off by default. For personal use")}>
			<SwitchRow
				label={t("Take setup-tokens")}
				sub={
					why.tokens ??
					t(
						"Stores the Claude setup-token you send here and gives it to Claude Code agents when they start. Without it, sign in with claude on this device."
					)
				}
				value={knowsSetupTokens(view, device) ? shown.claude_setup_token : true}
				off={isOff(why.tokens, lets)}
				onChange={take}
			/>
			<PartNote note={noteFor("tokens")} />
		</Card>
	);
};

/** When the device's `maxd` keeps it awake, worded for its system. */
export const SleepCard = ({ view, device, lets, why, saver }: CardProps) => {
	const { t } = useI18n();
	const { shown, save, noteFor } = saver;
	const os = view.tables.device.get(device)?.os;
	const wording = { context: wordingFor(os) };
	return (
		<Card title={t("Sleep")} note={t("On the charger by default")}>
			<PickRow
				label={t("Keep this Mac awake", wording)}
				sub={
					why.offline ??
					t(
						"A sleeping Mac stops maxd, so your phone, webhooks and scheduled tasks can't reach it. The display still turns off. Closing the lid still sleeps the Mac.",
						wording
					)
				}
				value={shown.keep_awake}
				options={keepAwakeOptions(os)}
				off={isOff(why.offline, lets)}
				note={noteFor("awake")}
				onPick={(mode) => void save("awake", { keep_awake: mode as KeepAwake })}
			/>
		</Card>
	);
};

/** Whether the device's `maxd` reads this month's Cursor usage, worded for its system. */
export const CursorCard = ({ view, device, lets, why, saver }: CardProps) => {
	const { t } = useI18n();
	const { shown, save, noteFor } = saver;
	const text = cursorUsageText([view.tables.device.get(device)?.os]);
	return (
		<Card title={t("Cursor usage")} note={text.hint}>
			<SwitchRow
				label={t("Enable Cursor usage")}
				sub={why.offline ?? text.sub}
				value={shown.cursor_usage}
				off={isOff(why.offline, lets)}
				onChange={(on) => void save("cursor", { cursor_usage: on })}
			/>
			<PartNote note={noteFor("cursor")} />
		</Card>
	);
};

/** The Incus network and storage pool new workspaces get, on a device with Incus. */
export const WorkspacesCard = ({ view, device, lets, why, saver }: CardProps) => {
	const { t } = useI18n();
	const { shown, save, noteFor } = saver;
	const host = view.tables.device.get(device)?.workspace_host;
	if (!host) return null;
	const off = isOff(why.offline, lets);
	return (
		<Card
			title={t("New workspaces")}
			note={t("What Incus gives each container MaxHQ makes here")}
		>
			<PickRow
				label={t("Network")}
				sub={
					why.offline ??
					t(
						"The Incus network new workspaces join. Pick one with a guard that keeps containers off your network."
					)
				}
				value={shown.workspace_network ?? ""}
				options={nameOptions(host.networks)}
				off={off}
				onPick={(network) => void save("workspace", { workspace_network: network })}
			/>
			<PickRow
				label={t("Storage pool")}
				sub={why.offline ?? t("The Incus storage pool new workspaces live on.")}
				value={shown.workspace_pool ?? ""}
				options={nameOptions(host.pools)}
				off={off}
				note={noteFor("workspace")}
				onPick={(pool) => void save("workspace", { workspace_pool: pool })}
			/>
		</Card>
	);
};

/** Whether the device holds the skill library. Turning it on moves the library here. */
export const LibraryCard = ({ view, device, name, live, lets, why }: CardProps) => {
	const { t } = useI18n();
	const { source } = useServices();
	const { note, run } = useAction();
	const holder = skillLibrary(view)?.device ?? null;
	const here = holder === device;
	const move = () =>
		run(t("Moving"), () => source.moveSkillLibrary(device), {
			done: t("Moved"),
			failed: t("Couldn't move it. Try again."),
		});
	return (
		<Card title={t("Skill library")} note={t("One device holds it at a time")}>
			<SwitchRow
				label={t("Holds the skill library")}
				sub={
					here
						? t(
								"{{name}} holds the skill library. To move it, turn this on for another device.",
								{ name }
							)
						: (why.offline ??
							(holder
								? t(
										"{{deviceName}} holds it now. Turning this on moves it and its sources to {{name}}.",
										{ deviceName: deviceName(view, holder), name }
									)
								: t(
										"No device holds it yet. Turning this on makes {{name}} hold it.",
										{ name }
									)))
				}
				value={here}
				off={!live || here || !lets}
				onChange={(on) => {
					if (on) void move();
				}}
			/>
			<PartNote note={note} />
		</Card>
	);
};
