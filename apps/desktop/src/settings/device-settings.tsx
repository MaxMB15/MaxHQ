// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A device's tab in Settings: how it's reached, the mode new agents on it
// start in with their usage limits, the notice before a banked reset
// expires and placement, where the worktrees made for agents go, what it
// saves of their files around each turn, when its
// idle agents settle, how long an alert that repeats an agent's last one
// stays quiet, and when a workflow run that may go on without its agents
// shows as quiet, the resources its
// agents get (how long an idle agent keeps its CLI running, how much of
// each agent's timeline its `maxd` keeps, and on a Mac when it keeps the
// Mac awake), how it fits pictures for agents, whether its terminals mark
// commands, whether it takes Claude setup-tokens, and, on a device with
// Incus, the network and storage pool new workspaces get, whether it holds
// the skill library, whether phones reach it over the network, how often it
// reads GitLab where it's signed in to one, and its test machines. The
// Network access card also says how long and how many of the device's old
// addresses the phones keep. Its `maxd` keeps them and reports them, and a
// save sends them all, so changing one keeps the others as the device has
// them. Holding
// the skill library is a move of its own, since only one device holds it.
// The phones signed in over the network each have a Revoke. On this Mac,
// the Network access card warns while Tailscale is installed but not
// connected, since phones can't reach it over the tailnet until it is.
//
// Three settings every device has show on the page instead, a row for each
// device: whether its agents read other agents and whether its Claude
// agents use claude.ai pages, in Permissions, and on a Mac whether it
// reads Cursor usage, in Accounts. Settings search finds the cards by
// their headings and labels.

import { useState } from "react";

import { type Services, useServices, useViewOf } from "@/app/services";
import { requestConfirm } from "@/components/confirm";
import { Switch } from "@/components/ui/switch";
import type { DeviceId, MissingAccess, PermissionMode } from "@maxhq/shared/bindings";
import { useNow } from "@maxhq/shared/lib/clock";
import type { KeepAwake, Placement } from "@maxhq/shared/fleet/wire";
import type { DeviceCardId } from "@maxhq/shared/guide/settings-link";
import { Picker } from "@/new-agent/picker";
import { modeOptions } from "@maxhq/shared/new-agent/spec";
import type { EntityKind, ViewState } from "@maxhq/shared/view/replica";
import { cn } from "@/lib/utils";
import { accountDevices } from "@maxhq/shared/settings/accounts";
import { connectionFacts } from "@maxhq/shared/settings/connection";
import { parseSettleDays } from "@maxhq/shared/settings/inbox";
import { idleReleaseOptions } from "@maxhq/shared/settings/idle-release";
import {
	historyOptions,
	memoryItemsOptions,
	NO_LIMIT_WARNING,
} from "@maxhq/shared/settings/memory";
import {
	DEFAULT_PORT,
	parsePort,
	sessionLine,
	signedIn,
	type SignedIn,
	tailnetWarning,
} from "@maxhq/shared/settings/network-access";
import {
	cursorUsageText,
	deviceSettingsOf,
	filledWorktreeSettings,
	keepAwakeOptions,
	keepsAwake,
	nameOptions,
	PLACEMENT_OPTIONS,
	readsCursorUsage,
	settingsWhy,
} from "@maxhq/shared/settings/device-settings";
import { effortDefaultRows } from "@maxhq/shared/settings/effort-defaults";
import { GUIDANCE_WORDS, knowsGuidance } from "@maxhq/shared/settings/agent-guidance";
import { knowsClaudeArtifacts } from "@maxhq/shared/settings/claude-artifacts";
import {
	knowsMissingAccess,
	MISSING_ACCESS,
	missingAccessTitle,
} from "@maxhq/shared/settings/missing-access";
import { moveLimitRows, moveLimitsHint, takesWork } from "@maxhq/shared/settings/move-limits";
import {
	filledAgentLimits,
	idleUnderPressure,
	keepsAgentLimits,
} from "@maxhq/shared/agent-limits/settings";
import { osDefaultNote } from "@maxhq/shared/settings/permission";
import { filledPictures } from "@maxhq/shared/settings/pictures";
import { knowsReadRights } from "@maxhq/shared/settings/read-rights";
import { resetNoticeOptions } from "@maxhq/shared/settings/reset-notice";
import { filledSavedFiles } from "@maxhq/shared/settings/saved-files";
import { knowsSetupTokens, setupTokenQuestion } from "@maxhq/shared/settings/setup-tokens";
import { knowsShellIntegration } from "@maxhq/shared/settings/shell-integration";
import { UNMARKED_WORK_OPTIONS, unmarkedWorkHint } from "@maxhq/shared/settings/unmarked-work";
import {
	DEFAULT_QUIET_MINUTES,
	MAX_QUIET_MINUTES,
	quietInRange,
	WORKFLOW_QUIET_WORDS,
	workflowQuietOptions,
} from "@maxhq/shared/settings/workflow-quiet";
import {
	DEFAULT_REPEAT_MINUTES,
	MAX_REPEAT_MINUTES,
	REPEAT_ALERT_WORDS,
	repeatAlertOptions,
	repeatInRange,
} from "@maxhq/shared/settings/repeat-alerts";
import { picksWindowsShell } from "@maxhq/shared/settings/windows-shell";
import {
	countInRange,
	DEFAULT_REMEMBERED,
	daysInRange,
	filledRemembered,
	MAX_REMEMBER_DAYS,
	MAX_REMEMBERED,
	REMEMBERED_WORDS,
	rememberDaysOptions,
	rememberedCountOptions,
	rememberedIsDefault,
} from "@maxhq/shared/settings/remembered-addresses";
import { offersSkills, skillLibrary } from "@maxhq/shared/skills/library";
import { kindLabel, offersTestHosts } from "@maxhq/shared/test-hosts/hosts";
import { deviceLive, placesOn } from "@maxhq/shared/test-hosts/place";
import { deviceName } from "@maxhq/shared/view/select";
import { filledContainerTokens } from "@maxhq/shared/forge/container-tokens";
import { filledGitlabSettings, runsGitlabEvents } from "@maxhq/shared/forge/gitlab-settings";
import { gitlabSignIns } from "@maxhq/shared/forge/sign-ins";
import { wordingFor } from "@maxhq/shared/lib/os";
import { TestMachines } from "@/test-hosts/device-test-hosts";

import { pickMode } from "./auto-consent";
import {
	CardScope,
	ConfirmButton,
	Part as CardPart,
	Row,
	Section,
	SEG,
	SEG_ITEM,
	StatusNote,
} from "./controls";
import { CheckoutFolderRow } from "./checkout-folder";
import { AgentLimitRows, AgentMemoryUsage } from "./agent-limits";
import { CompactAtDefaultRows, EffortDefaultRows } from "./effort-defaults";
import { GitlabContainersCard, gitlabContainersTerms } from "./gitlab-containers";
import { GitlabReadsCard, gitlabReadsTerms } from "./gitlab-reads";
import { type Custom, minutes, PresetPick, ResetRow } from "./prompts-settings";
import { PhoneAddress } from "./phones-settings";
import { NoSandboxNote } from "./no-sandbox-note";
import { NumberField } from "./number-field";
import { PictureRows, pictureTerms } from "./picture-fit";
import { failureOf, type Note } from "./result";
import { deviceCardId } from "./store";
import { SavedFilesCard, savedFilesTerms } from "./saved-files";
import { Value } from "./value";
import { WindowsShellRow, windowsShellTerms } from "./windows-shell";
import { WorktreesCard, worktreeTerms } from "./worktree-settings";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { useNote } from "@maxhq/shared/lib/use-note";
import { savePart, useDeviceSave } from "@maxhq/shared/settings/use-device-save";

/** Days typed after Custom… for how long phones keep an old address. */
const days = (least: number, most: number): Custom => ({
	get unit() {
		return translate("days");
	},
	least,
	most,
});

/** A count of addresses typed after Custom…. */
const addressCount = (least: number, most: number): Custom => ({
	get unit() {
		return translate("addresses");
	},
	least,
	most,
});

/** A phone signed in to the device over the network, with its Revoke. */
const PhoneSessionRow = ({ signed }: { signed: SignedIn }) => {
	useI18n();
	const { source } = useServices();
	const now = useNow(60_000);
	const [note, setNote] = useState<Note | null>(null);
	const revoke = async () => {
		try {
			const failure = failureOf(await source.revokePhoneSession(signed.session.id));
			if (failure) setNote({ text: failure, error: true });
		} catch (error) {
			console.warn(translate("Couldn't revoke the phone's sign-in"), error);
			setNote({ text: translate("Couldn't revoke it. Try again."), error: true });
		}
	};
	return (
		<Row
			title={<span className="selectable">{signed.name}</span>}
			sub={sessionLine(signed.session, now)}
		>
			<StatusNote note={note} />
			<ConfirmButton
				label={translate("Revoke")}
				question={translate("The phone has to pair again to reach it.")}
				confirm={translate("Revoke")}
				onConfirm={() => void revoke()}
			/>
		</Row>
	);
};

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

/** One device's settings as you change them, and why a part can't change now. */
const useDeviceFields = (view: ViewState, device: DeviceId, name: string, live: boolean) => {
	const saver = useDeviceSave(useServices().source, view, device);
	return { ...saver, saver, why: settingsWhy(view, device, name, live) };
};

/** The Connection card: what the view knows about how the device is reached, each to copy. */
const Connection = ({ device, view }: { device: DeviceId; view: ViewState }) => {
	useI18n();
	return (
		<Section title={translate("Connection")} id={deviceCardId("connection")}>
			<dl className="grid grid-cols-[150px_minmax(0,1fr)] items-center gap-x-3.5 gap-y-2 px-4 pt-2.5 pb-3.5 text-[12.5px]">
				{connectionFacts(view, device).map((fact) => (
					<div key={fact.label} className="contents">
						<dt className="text-muted-foreground">{fact.label}</dt>
						<dd className="flex min-w-0">
							<Value text={fact.value} what={fact.label} />
						</dd>
					</div>
				))}
			</dl>
			<PhoneAddress device={device} />
		</Section>
	);
};

// What the device's tab reads from the view.
const KINDS: readonly EntityKind[] = [
	"device",
	"device_settings",
	"device_tools",
	"device_link",
	"network",
	"account",
	"network_access",
	"phone_session",
	"phone",
	"phone_book",
	"skill_library",
	"test_host",
	"test_lease",
	"credential",
];

/** The cards of `device`'s tab, or of those in `only`, while a search picks some. */
export const DeviceSettings = ({
	device,
	name,
	only,
}: {
	device: DeviceId;
	/** The device's name, as the sidebar shows it. */
	name: string;
	only?: ReadonlySet<DeviceCardId> | null;
}) => {
	useI18n();
	const view = useViewOf(KINDS);
	const now = useNow(5000);
	const live = deviceLive(view, device, now);
	const listed = new Set(deviceCards(view, device).map((card) => card.id));
	const shows = (card: DeviceCardId) => listed.has(card) && (!only || only.has(card));
	return (
		<CardScope.Provider value={name}>
			{shows("connection") ? <Connection device={device} view={view} /> : null}
			<Cards device={device} name={name} live={live} view={view} shows={shows} />
			{shows("test-machines") ? (
				<TestMachines device={device} name={name} live={live} view={view} />
			) : null}
		</CardScope.Provider>
	);
};

// The cards that save the device's settings, in order.
const Cards = ({
	device,
	name,
	live,
	view,
	shows,
}: {
	device: DeviceId;
	name: string;
	/** Whether the device's `maxd` answers, so it can take the change. */
	live: boolean;
	view: ViewState;
	shows: (card: DeviceCardId) => boolean;
}) => {
	useI18n();
	const services = useServices();
	const { saver, shown, save, noteFor, reject, why } = useDeviceFields(view, device, name, live);
	const host = view.tables.device.get(device)?.workspace_host ?? null;
	const os = view.tables.device.get(device)?.os;
	// Whether the device's maxd answers memory pressure, which shortens the idle time.
	const limitsShown = keepsAgentLimits(view, device);
	// The Sleep card's and the Terminals card's words name this device's
	// system, not the app's.
	const wording = { context: wordingFor(os) };
	// A maxd from before network access publishes none.
	const access = view.tables.network_access.get(device);
	// On this Mac, Tailscale installed but not connected keeps phones off the tailnet.
	const tailnet = tailnetWarning(view, device, name);
	const remembered = filledRemembered(shown.remembered_addresses);
	const addresses = savePart(saver, "remembered_addresses");
	const remember = (change: Partial<typeof remembered>, key?: string) =>
		addresses.save({ ...remembered, ...change }, key);
	const holder = skillLibrary(view)?.device ?? null;
	const { said: moved, say: sayMoved } = useNote<"library">();
	const moveLibrary = () =>
		moveSkillLibrary(services, device, (note) => sayMoved("library", note));
	// Turning setup-tokens on says what that means first.
	const takeTokens = async (on: boolean) => {
		if (on && !(await requestConfirm(services, setupTokenQuestion(name)))) return;
		await save("claude_setup_token", { claude_setup_token: on });
	};

	return (
		<>
			{shows("new-agents") ? (
				<Section
					title={translate("New agents")}
					id={deviceCardId("new-agents")}
					label={translate("Settings for {{name}}", { name: name })}
					hint={osDefaultNote(os)}
				>
					<Row
						title={translate("Default mode")}
						sub={
							why.offline ??
							translate(
								"New agents here start in this mode unless you pick another. Running agents keep theirs."
							)
						}
						note={noteFor("default_permission")}
					>
						<Picker
							label={translate("Mode")}
							value={shown.default_permission}
							options={modeOptions(undefined)}
							onChange={(picked) => {
								const mode = picked as PermissionMode;
								pickMode(
									services,
									mode,
									() =>
										void save("default_permission", {
											default_permission: mode,
										})
								);
							}}
							disabled={!live}
						/>
					</Row>
					<NoSandboxNote os={os} className="border-t border-sidebar-border px-4 py-2.5" />
					<EffortDefaultRows
						view={view}
						device={device}
						name={name}
						live={live}
						shown={shown}
						noteFor={noteFor}
						onSave={(at, change) => void save(at, change)}
					/>
					<CompactAtDefaultRows
						view={view}
						device={device}
						name={name}
						live={live}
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
							sub={why.guidance ?? GUIDANCE_WORDS.sub}
							note={noteFor("agent_guidance")}
						>
							<Switch
								aria-label={GUIDANCE_WORDS.label}
								checked={knowsGuidance(view, device) && shown.agent_guidance}
								disabled={why.guidance !== null}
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
								why.limits ??
								translate(
									"An agent that a usage limit stops mid-turn gets a message to carry on once the limit resets. This is the default; turn it on or off for one agent from its menu in the sidebar."
								)
							}
							note={noteFor("continue_claude_at_limit")}
						>
							<Switch
								aria-label={translate(
									"Claude Code agents continue after the limit"
								)}
								checked={shown.continue_claude_at_limit}
								disabled={why.limits !== null}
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
								why.limits ??
								translate(
									"The same for Codex. Cursor agents wait for you, since Cursor doesn't say when a limit resets."
								)
							}
							note={noteFor("continue_codex_at_limit")}
						>
							<Switch
								aria-label={translate("Codex agents continue after the limit")}
								checked={shown.continue_codex_at_limit}
								disabled={why.limits !== null}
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
								why.resetNotice ??
								translate(
									"{{name}} tells you before a banked Codex reset of one of its accounts expires, in the bell and on your phones, even while the app is closed.",
									{ name: name }
								)
							}
							note={noteFor("reset_notice_hours")}
						>
							<Picker
								label={translate("Notice before one expires")}
								value={String(shown.reset_notice_hours)}
								options={resetNoticeOptions(shown.reset_notice_hours)}
								onChange={(hours) =>
									void save("reset_notice_hours", {
										reset_notice_hours: Number(hours),
									})
								}
								disabled={why.resetNotice !== null}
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
							sub={
								why.offline ??
								translate(
									"When more than one device could run a new agent, MaxHQ picks the one with the most free CPU and memory. Prefer makes {{name}} count twice.",
									{ name: name }
								)
							}
							note={noteFor("placement")}
						>
							<Picker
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
							sub={why.moves ?? moveLimitsHint(name)}
						/>
						{moveLimitRows(shown.move_limits, takesWork(view, device)).map((row) => (
							<Row
								key={row.key}
								title={row.label}
								note={noteFor(`move_limits.${row.key}`)}
							>
								<Picker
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
									disabled={why.moves !== null}
								/>
							</Row>
						))}
						<CheckoutFolderRow
							device={device}
							kept={shown.checkout_folder ?? null}
							why={why.checkouts}
							note={noteFor("checkout_folder")}
							onSave={(checkout_folder) =>
								void save("checkout_folder", { checkout_folder })
							}
						/>
					</CardPart>
				</Section>
			) : null}
			{shows("worktrees") ? (
				<WorktreesCard
					device={device}
					name={name}
					shown={filledWorktreeSettings(shown.worktrees)}
					why={why.worktrees}
					saver={savePart(saver, "worktrees")}
				/>
			) : null}
			{shows("saved-files") ? (
				<SavedFilesCard
					device={device}
					name={name}
					os={os}
					shown={filledSavedFiles(shown.saved_files)}
					why={why.savedFiles}
					saver={savePart(saver, "saved_files")}
				/>
			) : null}
			{shows("inbox") ? (
				<Section
					title={translate("Inbox")}
					id={deviceCardId("inbox")}
					label={translate("Inbox settings for {{name}}", { name: name })}
					hint={translate("Idle agents settle after 5 days by default")}
				>
					<Row
						title={translate("Auto-settle after")}
						sub={
							why.inbox ??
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
							disabled={why.inbox !== null}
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
							why.inbox ??
							translate(
								"Agents that stop at a usage limit snooze until the limit resets, then come back."
							)
						}
						note={noteFor("snooze_at_limit")}
					>
						<Switch
							aria-label={translate("Snooze at the limit")}
							checked={shown.snooze_at_limit}
							disabled={why.inbox !== null}
							onCheckedChange={(on) =>
								void save("snooze_at_limit", { snooze_at_limit: on })
							}
						/>
					</Row>
					<CardPart
						title={translate("Agent status")}
						label={translate("Agent status on {{name}}", { name: name })}
						hint={translate("Left running by default")}
					>
						<Row
							title={translate("Background commands it didn't mark")}
							sub={why.unmarked ?? unmarkedWorkHint(shown.unmarked_work)}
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
										disabled={why.unmarked !== null}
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
							sub={why.repeatAlerts ?? REPEAT_ALERT_WORDS.quietHint}
							note={noteFor("repeat_alert_minutes")}
						>
							<PresetPick
								label={REPEAT_ALERT_WORDS.quiet}
								value={shown.repeat_alert_minutes}
								options={repeatAlertOptions(shown.repeat_alert_minutes)}
								custom={minutes(1, MAX_REPEAT_MINUTES)}
								onPick={(value) =>
									void save("repeat_alert_minutes", {
										repeat_alert_minutes: repeatInRange(value),
									})
								}
								disabled={why.repeatAlerts !== null}
							/>
						</Row>
						<ResetRow
							disabled={
								why.repeatAlerts !== null ||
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
							sub={why.workflowQuiet ?? WORKFLOW_QUIET_WORDS.quietHint}
							note={noteFor("workflow_quiet_minutes")}
						>
							<PresetPick
								label={WORKFLOW_QUIET_WORDS.quiet}
								value={shown.workflow_quiet_minutes}
								options={workflowQuietOptions(shown.workflow_quiet_minutes)}
								custom={minutes(1, MAX_QUIET_MINUTES)}
								onPick={(value) =>
									void save("workflow_quiet_minutes", {
										workflow_quiet_minutes: quietInRange(value),
									})
								}
								disabled={why.workflowQuiet !== null}
							/>
						</Row>
						<ResetRow
							disabled={
								why.workflowQuiet !== null ||
								shown.workflow_quiet_minutes === DEFAULT_QUIET_MINUTES
							}
							onReset={() =>
								void save("workflow_quiet_minutes", {
									workflow_quiet_minutes: DEFAULT_QUIET_MINUTES,
								})
							}
						/>
					</CardPart>
				</Section>
			) : null}
			{shows("resources") ? (
				<Section title={translate("Resources")} id={deviceCardId("resources")}>
					<CardPart
						title={translate("Idle agents")}
						label={translate("Idle agents on {{name}}", { name: name })}
						hint={translate("1 hour by default")}
					>
						<Row
							title={translate("Stop idle CLIs after")}
							sub={
								why.idle ??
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
							<Picker
								label={translate("Stop idle CLIs after")}
								value={String(shown.idle_release_minutes)}
								options={idleReleaseOptions(shown.idle_release_minutes)}
								onChange={(minutes) =>
									void save("idle_release_minutes", {
										idle_release_minutes: Number(minutes),
									})
								}
								disabled={why.idle !== null}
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
								why.memory ??
								translate(
									"maxd keeps this many of each agent's newest items in memory, and the rest on disk until a client scrolls back. More uses more memory per agent."
								)
							}
							note={noteFor("memory_items")}
						>
							<Picker
								label={translate("Recent items kept in memory per agent")}
								value={String(shown.memory_items)}
								options={memoryItemsOptions(shown.memory_items)}
								onChange={(items) =>
									void save("memory_items", { memory_items: Number(items) })
								}
								disabled={why.memory !== null}
							/>
						</Row>
						<Row
							title={translate("History kept per agent")}
							sub={
								why.memory ?? (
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
							<Picker
								label={translate("History kept per agent")}
								value={String(shown.history_mib)}
								options={historyOptions(shown.history_mib)}
								wrapDetails
								onChange={(mib) =>
									void save("history_mib", { history_mib: Number(mib) })
								}
								disabled={why.memory !== null}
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
								sub={
									why.offline ??
									translate(
										"A sleeping Mac stops maxd, so your phone, webhooks and scheduled tasks can't reach it. The display still turns off. Closing the lid still sleeps the Mac.",
										wording
									)
								}
								note={noteFor("keep_awake")}
							>
								<Picker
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
			) : null}
			{shows("pictures") ? (
				<Section
					title={translate("Pictures")}
					id={deviceCardId("pictures")}
					label={translate("Pictures on {{name}}", { name: name })}
					hint={translate("On by default, at each vendor's limits")}
				>
					<PictureRows
						pictures={filledPictures(shown.pictures)}
						why={why.pictures}
						saver={savePart(saver, "pictures")}
					/>
				</Section>
			) : null}
			{shows("terminals") ? (
				<Section
					title={translate("Terminals")}
					id={deviceCardId("terminals")}
					label={translate("Terminals on {{name}}", { name: name })}
					hint={translate("Shell integration on by default")}
				>
					<Row
						title={translate("Shell integration")}
						sub={
							why.shell ??
							translate(
								"MaxHQ adds hooks to zsh, bash and fish so it can tell commands apart. Off starts shells exactly as your startup files say. Applies to terminals opened after the change.",
								wording
							)
						}
						note={noteFor("shell_integration")}
					>
						<Switch
							aria-label={translate("Shell integration")}
							checked={knowsShellIntegration(view, device) && shown.shell_integration}
							disabled={why.shell !== null}
							onCheckedChange={(on) =>
								void save("shell_integration", { shell_integration: on })
							}
						/>
					</Row>
					<WindowsShellRow
						view={view}
						device={device}
						why={why.offline}
						value={shown.windows_shell}
						note={noteFor("windows_shell")}
						onSave={(shell) => void save("windows_shell", { windows_shell: shell })}
					/>
				</Section>
			) : null}
			{shows("setup-tokens") ? (
				<Section
					title={translate("Claude setup-tokens")}
					id={deviceCardId("setup-tokens")}
					label={translate("Claude setup-tokens for {{name}}", { name: name })}
					hint={translate("Off by default. For personal use")}
				>
					<Row
						title={translate("Take setup-tokens")}
						sub={
							why.tokens ??
							translate(
								"Stores the Claude setup-token you send here and gives it to Claude Code agents when they start. Without it, sign in with claude on this device."
							)
						}
						note={noteFor("claude_setup_token")}
					>
						<Switch
							aria-label={translate("Take setup-tokens")}
							checked={
								knowsSetupTokens(view, device) ? shown.claude_setup_token : true
							}
							disabled={why.tokens !== null}
							onCheckedChange={(on) => void takeTokens(on)}
						/>
					</Row>
				</Section>
			) : null}
			{host && shows("workspaces") ? (
				<Section
					title={translate("New workspaces")}
					id={deviceCardId("workspaces")}
					label={translate("Workspace settings for {{name}}", { name: name })}
					hint={translate("What Incus gives each container MaxHQ makes here")}
				>
					<Row
						title={translate("Network")}
						sub={
							why.offline ??
							translate(
								"The Incus network new workspaces join. Pick one with a guard that keeps containers off your network."
							)
						}
						note={noteFor("workspace_network")}
					>
						<Picker
							label={translate("Network")}
							value={shown.workspace_network ?? ""}
							options={nameOptions(host.networks)}
							onChange={(network) =>
								void save("workspace_network", { workspace_network: network })
							}
							disabled={!live}
						/>
					</Row>
					<Row
						title={translate("Storage pool")}
						sub={
							why.offline ??
							translate("The Incus storage pool new workspaces live on.")
						}
						note={noteFor("workspace_pool")}
					>
						<Picker
							label={translate("Storage pool")}
							value={shown.workspace_pool ?? ""}
							options={nameOptions(host.pools)}
							onChange={(pool) =>
								void save("workspace_pool", { workspace_pool: pool })
							}
							disabled={!live}
						/>
					</Row>
				</Section>
			) : null}
			{shows("library") ? (
				<Section
					title={translate("Skill library")}
					id={deviceCardId("library")}
					label={translate("Skill library for {{name}}", { name: name })}
					hint={translate("One device holds it at a time")}
				>
					<Row
						title={translate("Holds the skill library")}
						sub={
							holder === device
								? translate(
										"{{name}} holds the skill library. To move it, turn this on for another device.",
										{ name: name }
									)
								: why.offline
									? why.offline
									: holder
										? translate(
												"{{deviceName}} holds it now. Turning this on moves it and its sources to {{name}}.",
												{ deviceName: deviceName(view, holder), name: name }
											)
										: translate(
												"No device holds it yet. Turning this on makes {{name}} hold it.",
												{ name: name }
											)
						}
						note={moved?.note}
					>
						<Switch
							aria-label={translate("Holds the skill library")}
							checked={holder === device}
							disabled={!live || holder === device}
							onCheckedChange={(on) => {
								if (on) void moveLibrary();
							}}
						/>
					</Row>
				</Section>
			) : null}
			{access && shows("network") ? (
				<Section
					title={translate("Network access")}
					id={deviceCardId("network")}
					label={translate("Network access for {{name}}", { name: name })}
					hint={translate("Off by default")}
				>
					<Row
						title={translate("Network access")}
						sub={
							<>
								<span className="block">
									{why.offline ??
										translate(
											"Phones on the same network or tailnet can reach {{name}} while it's on.",
											{ name: name }
										)}
								</span>
								{access.problem ? (
									<span className="block text-status-busy-text">
										{access.problem}
									</span>
								) : null}
							</>
						}
						note={noteFor("network.on")}
					>
						<Switch
							aria-label={translate("Network access")}
							checked={shown.network.on ?? false}
							disabled={!live}
							onCheckedChange={(on) =>
								void save("network.on", { network: { ...shown.network, on } })
							}
						/>
					</Row>
					<Row
						title={translate("Port")}
						sub={
							why.offline ??
							translate(
								"The port phones reach {{name}} on. {{DEFAULT_PORT}} by default.",
								// As text, since a port is a name and takes no separator.
								{ name: name, DEFAULT_PORT: String(DEFAULT_PORT) }
							)
						}
						note={noteFor("network.port")}
					>
						<NumberField
							label={translate("Port")}
							value={shown.network.port ?? DEFAULT_PORT}
							disabled={!live}
							onCommit={(text) => {
								const parsed = parsePort(text);
								if (parsed.ok) {
									void save("network.port", {
										network: { ...shown.network, port: parsed.port },
									});
								} else reject("network.port", parsed.reason);
								return parsed.ok;
							}}
							onRevert={() => reject("network.port", null)}
						/>
					</Row>
					{access.on && access.hosts.length > 0 ? (
						<Row
							title={translate("Addresses for phones")}
							sub={access.hosts.join(", ")}
						/>
					) : null}
					{tailnet ? (
						<Row
							title={<span className="text-status-busy-text">{tailnet.title}</span>}
							sub={tailnet.sub}
						/>
					) : null}
					{signedIn(view, device).map((signed) => (
						<PhoneSessionRow key={signed.session.id} signed={signed} />
					))}
					<CardPart
						title={REMEMBERED_WORDS.group}
						label={translate("Remembered addresses for {{name}}", { name: name })}
						hint={REMEMBERED_WORDS.hint}
					>
						<Row
							title={REMEMBERED_WORDS.keepFor}
							sub={why.remembered ?? REMEMBERED_WORDS.keepForHint(name)}
							note={addresses.noteFor("days")}
						>
							<PresetPick
								label={REMEMBERED_WORDS.keepFor}
								value={remembered.days}
								options={rememberDaysOptions(remembered.days)}
								custom={days(1, MAX_REMEMBER_DAYS)}
								onPick={(value) => remember({ days: daysInRange(value) }, "days")}
								disabled={why.remembered !== null}
							/>
						</Row>
						<Row
							title={REMEMBERED_WORDS.keepAtMost}
							sub={why.remembered ?? REMEMBERED_WORDS.keepAtMostHint(name)}
							note={addresses.noteFor("count")}
						>
							<PresetPick
								label={REMEMBERED_WORDS.keepAtMost}
								value={remembered.count}
								options={rememberedCountOptions(remembered.count)}
								custom={addressCount(1, MAX_REMEMBERED)}
								onPick={(value) =>
									remember({ count: countInRange(value) }, "count")
								}
								disabled={why.remembered !== null || remembered.days === 0}
							/>
						</Row>
						<ResetRow
							note={addresses.noteFor()}
							disabled={why.remembered !== null || rememberedIsDefault(remembered)}
							onReset={() => remember(DEFAULT_REMEMBERED)}
						/>
					</CardPart>
				</Section>
			) : null}
			{shows("gitlab-reads") ? (
				<GitlabReadsCard
					name={name}
					shown={filledGitlabSettings(shown.gitlab)}
					why={why.gitlab}
					events={runsGitlabEvents(view, device)}
					saver={savePart(saver, "gitlab")}
				/>
			) : null}
			{shows("gitlab-containers") ? (
				<GitlabContainersCard
					device={device}
					name={name}
					shown={filledContainerTokens(shown.gitlab_containers)}
					why={why.containerTokens}
					saver={savePart(saver, "gitlab_containers")}
				/>
			) : null}
		</>
	);
};

/** Moves the skill library to `device`, saying how it went. */
const moveSkillLibrary = async (
	services: Services,
	device: DeviceId,
	say: (note: Note) => void
) => {
	say({ text: translate("Moving"), error: false });
	try {
		const failure = failureOf(await services.source.moveSkillLibrary(device));
		say(
			failure
				? { text: failure, error: true }
				: { text: translate("Moved"), error: false, passing: true }
		);
	} catch (error) {
		console.warn(translate("Couldn't move the skill library"), error);
		say({ text: translate("Couldn't move it. Try again."), error: true });
	}
};

/** The tables the page's rows for every device read. */
const EVERY_DEVICE: readonly EntityKind[] = ["device", "device_settings", "device_link", "network"];

/** A device's row in the Other agents card. */
const ReadsRow = ({ device, name, view }: { device: DeviceId; name: string; view: ViewState }) => {
	useI18n();
	const now = useNow(5000);
	const live = deviceLive(view, device, now);
	const { shown, save, noteFor, why } = useDeviceFields(view, device, name, live);
	return (
		<Row
			title={<span className="selectable">{name}</span>}
			sub={why.reads}
			note={noteFor("read_other_agents")}
		>
			<Switch
				aria-label={translate("{{value1}} on {{name}}", {
					value1: translate("Agents can read other agents"),
					name,
				})}
				checked={knowsReadRights(view, device) && shown.read_other_agents}
				disabled={why.reads !== null}
				onCheckedChange={(on) => void save("read_other_agents", { read_other_agents: on })}
			/>
		</Row>
	);
};

/** A device's row for what its `maxd` does when an agent needs access it doesn't have. */
const MissingAccessRow = ({
	device,
	name,
	view,
}: {
	device: DeviceId;
	name: string;
	view: ViewState;
}) => {
	useI18n();
	const now = useNow(5000);
	const live = deviceLive(view, device, now);
	const { shown, save, noteFor, why } = useDeviceFields(view, device, name, live);
	return (
		<Row
			title={<span className="selectable">{name}</span>}
			sub={why.access}
			note={noteFor("missing_access")}
		>
			<Picker
				label={translate("{{value1}} on {{name}}", {
					value1: missingAccessTitle(),
					name,
				})}
				value={knowsMissingAccess(view, device) ? shown.missing_access : "refuse"}
				options={MISSING_ACCESS}
				wrapDetails
				disabled={why.access !== null}
				onChange={(value) =>
					void save("missing_access", { missing_access: value as MissingAccess })
				}
			/>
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
								"If a device may be compromised, remove it under Devices, which cuts its link on every device."
							)}
						</span>
					</>
				}
			/>
			{devices.map(({ device, name }) => (
				<ReadsRow key={device} device={device} name={name} view={view} />
			))}
			<Row
				title={missingAccessTitle()}
				sub={translate(
					"A test device, starting an agent, or reaching an agent its access doesn't cover. Ask me is the default."
				)}
			/>
			{devices.map(({ device, name }) => (
				<MissingAccessRow key={device} device={device} name={name} view={view} />
			))}
		</Section>
	);
};

/** A device's row in the claude.ai pages card. */
const ArtifactsRow = ({
	device,
	name,
	view,
}: {
	device: DeviceId;
	name: string;
	view: ViewState;
}) => {
	useI18n();
	const now = useNow(5000);
	const live = deviceLive(view, device, now);
	const { shown, save, noteFor, why } = useDeviceFields(view, device, name, live);
	return (
		<Row
			title={<span className="selectable">{name}</span>}
			sub={why.artifacts}
			note={noteFor("claude_artifacts")}
		>
			<Switch
				aria-label={translate("{{value1}} on {{name}}", {
					value1: translate("Claude agents can use claude.ai artifacts"),
					name,
				})}
				checked={knowsClaudeArtifacts(view, device) && shown.claude_artifacts}
				disabled={why.artifacts !== null}
				onCheckedChange={(on) => void save("claude_artifacts", { claude_artifacts: on })}
			/>
		</Row>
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
				<ArtifactsRow key={device} device={device} name={name} view={view} />
			))}
		</Section>
	);
};

/** A device's row in the Cursor usage card. */
const CursorRow = ({ device, name, view }: { device: DeviceId; name: string; view: ViewState }) => {
	useI18n();
	const now = useNow(5000);
	const live = deviceLive(view, device, now);
	const { shown, save, noteFor, why } = useDeviceFields(view, device, name, live);
	return (
		<Row
			title={<span className="selectable">{name}</span>}
			sub={why.offline}
			note={noteFor("cursor_usage")}
		>
			<Switch
				aria-label={translate("{{value1}} on {{name}}", {
					value1: translate("Enable Cursor usage"),
					name,
				})}
				checked={shown.cursor_usage}
				disabled={!live}
				onCheckedChange={(on) => void save("cursor_usage", { cursor_usage: on })}
			/>
		</Row>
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
				<CursorRow key={device} device={device} name={name} view={view} />
			))}
		</Section>
	);
};
