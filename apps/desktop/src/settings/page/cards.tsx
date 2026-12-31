// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What Settings holds, in order: its groups, each one's cards with where
// they apply and the labels the search looks through, the views of their
// own, and the index a search runs over. Which group a card is in is in
// `guide/settings-link`, since a link goes there too. The guide's map reads
// the same lists, so a card Settings shows is a card the guide covers.

import type { ComponentType } from "react";

import { CLIS_TERMS } from "@/clis/clis-page";
import { keyHint, SHORTCUTS } from "@/layout/shortcuts";
import { onMac } from "@/native/platform";
import { SHORTCUT_GROUPS, shortcutRows } from "@/shortcut-list/rows";
import { SKILLS_LIBRARY_TERMS } from "@/skills/library-page";
import { PROJECT_SKILLS_TERMS } from "@/skills/skills-tab";
import { COUNTING_TERMS } from "@maxhq/shared/counting/counting";
import {
	type DeviceCardId,
	groupOf,
	LOGIN_VIEWS,
	type PageCard,
	type SettingsGroup,
} from "@maxhq/shared/guide/settings-link";
import { t as translate } from "@maxhq/shared/i18n";
import { accountDevices } from "@maxhq/shared/settings/accounts";
import { LOGIN_HINT, type LoginPage } from "@maxhq/shared/settings/login-steps";
import { listedProjects } from "@maxhq/shared/view/own-projects";
import type { ViewState } from "@maxhq/shared/view/replica";

import {
	ACCESS_KEYS_TERMS,
	AccessKeysCard,
	GRANTS_TERMS,
	GrantsCard,
	NEW_PERMISSIONS_TERMS,
	NewPermissionsCard,
} from "../agent-tools-settings";
import {
	ACTION_TIMING_TERMS,
	ActionTimingCard,
	NEEDS_YOU_TERMS,
	NeedsYouCard,
} from "../action-settings";
import { APNS_LOGIN_TERMS } from "../apns-login";
import { APP_KEYS_TERMS, AppKeysCard } from "../app-keys";
import { APPEARANCE_TERMS, AppearanceSettingsPage } from "../appearance-settings";
import { APPROVALS_TERMS, ApprovalsSettings } from "../approvals-settings";
import { CLAUDE_LOGIN_TERMS } from "../claude-login";
import { CODEX_LOGIN_TERMS } from "../codex-login";
import { COLORS_TERMS, ColorsCard } from "../color-settings";
import { CONVERSATION_TERMS, ConversationSection } from "../conversation-settings";
import { CURSOR_LOGIN_TERMS } from "../cursor-login";
import { FCM_LOGIN_TERMS } from "../fcm-login";
import {
	CLAUDE_ARTIFACTS_TERMS,
	ClaudeArtifactsCard,
	CURSOR_USAGE_TERMS,
	CursorUsageCard,
	OTHER_AGENTS_TERMS,
	OtherAgentsCard,
} from "../every-device";
import { deviceCards } from "../device/cards";
import { DISPATCHER_TERMS, DispatcherSettingsPage } from "../dispatcher-settings";
import { DOCK_BADGE_TERMS, DockBadgeSection } from "../dock-badge-settings";
import { FULL_DISK_ACCESS_TERMS, FullDiskAccessSection } from "../full-disk-access-settings";
import {
	COMPOSER_TERMS,
	ComposerSettings,
	EDITOR_TERMS,
	OPEN_IN_TERMS,
	OpenInSettings,
	OwnEditorSettings,
} from "../editor-settings";
import { GITHUB_LOGIN_TERMS } from "../github-login";
import { GITLAB_LOGIN_TERMS } from "../gitlab-login";
import { KEYBOARD_TERMS, KeyboardSettings } from "../keyboard-settings";
import { LOCAL_MODELS_TERMS } from "../local-models-settings";
import { LOGIN_STEPS } from "../login-steps";
import { MEMORY_TERMS, MemorySettingsSection } from "../memory-settings";
import { OPENROUTER_LOGIN_TERMS } from "../openrouter-login";
import { NOTIFICATIONS_TERMS, NotificationsSettingsPage } from "../notifications-settings";
import { PHONES_TERMS, PhonesSettingsPage } from "../phones-settings";
import { ApnsKey, FcmKey } from "../push-keys";
import { PORT_PROMPTS_TERMS, PortPromptsSection } from "../port-prompts-settings";
import { PrivacySettings } from "../privacy-settings";
import { projectTerms } from "../project-settings";
import { SCHEDULED_TASKS_TERMS } from "../scheduled-tasks-settings";
import { SIDEBAR_TERMS, SidebarSettingsPage } from "../sidebar-settings";
import { SPEECH_TERMS, SpeechSettings } from "../speech-settings";
import { TOUR_TERMS, TourSettings } from "../tour-settings";
import { UPDATES_TERMS, UpdatesSettingsPage } from "../updates-settings";
import { ACCOUNTS_TERMS, AccountsCard } from "./accounts";
import type { DetailEntry, SearchIndex } from "./find";
import { PROJECTS_TERMS, ProjectsCard } from "./projects";
import { REMEMBERED_TERMS, RememberedAnswersCard } from "./remembered";

/** A group: its heading and the line beside it, in English, as their keys. */
export type GroupEntry = {
	readonly group: SettingsGroup;
	readonly label: string;
	readonly hint: string;
};

export const GROUPS: readonly GroupEntry[] = [
	{ group: "general", label: "General", hint: "Look, language, updates and help" },
	{ group: "chat", label: "Chat", hint: "The composer, the sidebar, the dispatcher" },
	{ group: "notifications", label: "Notifications", hint: "What MaxHQ tells you, and where" },
	{
		group: "actions",
		label: "Actions and approvals",
		hint: "What waits on you, and how you answer it",
	},
	{ group: "accounts", label: "Accounts", hint: "Who agents run as, on each device" },
	{ group: "devices", label: "Devices", hint: "Each device's own settings" },
	{ group: "phones", label: "Phones", hint: "The phones you paired, and their pushes" },
	{
		group: "permissions",
		label: "Permissions",
		hint: "What agents may do to each other and to devices",
	},
	{ group: "projects", label: "Projects", hint: "Each project's own settings" },
];

/** Where a card applies: on this Mac alone, or on every device. */
export type Scope = "mac" | "every";

/** The tag a card's scope shows, as its key. */
export const SCOPE_LABEL: Record<Scope, string> = { mac: "This Mac", every: "Every device" };

/** A group's card. A device's are in `device/cards`. */
export type PageEntry = {
	readonly card: PageCard;
	/** Its title, in English, as its key. */
	readonly title: string;
	/** The line beside its title, if it has one the search should know, as its key. */
	readonly hint?: string;
	readonly scope: Scope;
	/** The labels on it, as their keys, which the search and the guide look through. */
	readonly terms: readonly string[];
	/** The small heading it sits under in its group, if any, as its key. */
	readonly under?: string;
	/** Whether it shows on the system the page runs on, when only some have it. */
	readonly shows?: () => boolean;
	readonly Body: ComponentType;
};

/** Whether `entry` shows on the system the page runs on. */
export const showsHere = (entry: PageEntry): boolean => entry.shows?.() ?? true;

/** The groups' cards, in order. */
export const PAGE: readonly PageEntry[] = [
	{
		card: "appearance",
		title: "Appearance",
		scope: "mac",
		terms: APPEARANCE_TERMS,
		Body: AppearanceSettingsPage,
	},
	{
		card: "updates",
		title: "Updates",
		scope: "mac",
		terms: UPDATES_TERMS,
		Body: UpdatesSettingsPage,
	},
	{
		card: "privacy",
		title: "Privacy",
		scope: "mac",
		terms: COUNTING_TERMS,
		Body: PrivacySettings,
	},
	{
		card: "tour",
		title: "Tour and help",
		scope: "mac",
		terms: TOUR_TERMS,
		Body: TourSettings,
	},
	{
		card: "keyboard",
		title: "Keyboard",
		scope: "mac",
		terms: KEYBOARD_TERMS,
		Body: KeyboardSettings,
	},
	{
		card: "memory",
		title: "Memory",
		scope: "mac",
		terms: MEMORY_TERMS,
		Body: MemorySettingsSection,
	},
	{
		card: "composer",
		title: "Composer",
		scope: "mac",
		terms: COMPOSER_TERMS,
		Body: ComposerSettings,
	},
	{
		card: "speech",
		title: "Speech to text",
		scope: "mac",
		terms: SPEECH_TERMS,
		shows: onMac,
		Body: SpeechSettings,
	},
	{
		card: "open-in",
		title: "Open in",
		scope: "mac",
		terms: OPEN_IN_TERMS,
		Body: OpenInSettings,
	},
	{
		card: "file-editor",
		title: "Editor",
		scope: "mac",
		terms: EDITOR_TERMS,
		Body: OwnEditorSettings,
	},
	{
		card: "above-conversation",
		title: "Above the conversation",
		scope: "mac",
		terms: PORT_PROMPTS_TERMS,
		Body: PortPromptsSection,
	},
	{
		card: "in-conversation",
		title: "In the conversation",
		scope: "mac",
		terms: CONVERSATION_TERMS,
		Body: ConversationSection,
	},
	{
		card: "sidebar",
		title: "Sidebar",
		scope: "mac",
		terms: SIDEBAR_TERMS,
		Body: SidebarSettingsPage,
	},
	{
		card: "dispatcher",
		title: "Dispatcher",
		scope: "mac",
		terms: DISPATCHER_TERMS,
		Body: DispatcherSettingsPage,
	},
	{
		card: "notifications",
		title: "Notifications",
		scope: "mac",
		terms: NOTIFICATIONS_TERMS,
		Body: NotificationsSettingsPage,
	},
	{
		card: "badge",
		title: "Badge",
		scope: "mac",
		terms: DOCK_BADGE_TERMS,
		Body: DockBadgeSection,
	},
	{
		card: "colors",
		title: "Colors",
		scope: "mac",
		terms: COLORS_TERMS,
		Body: ColorsCard,
	},
	{
		card: "needs-you",
		title: "Needs you",
		scope: "mac",
		terms: NEEDS_YOU_TERMS,
		Body: NeedsYouCard,
	},
	{
		card: "action-timing",
		title: "Action timing",
		scope: "every",
		terms: ACTION_TIMING_TERMS,
		Body: ActionTimingCard,
	},
	{
		card: "approvals",
		title: "Approvals",
		scope: "every",
		terms: APPROVALS_TERMS,
		Body: ApprovalsSettings,
	},
	{
		card: "accounts",
		title: "Logins",
		scope: "every",
		terms: ACCOUNTS_TERMS,
		Body: AccountsCard,
	},
	{
		card: "cursor-usage",
		title: "Cursor usage",
		scope: "every",
		terms: CURSOR_USAGE_TERMS,
		Body: CursorUsageCard,
	},
	{
		card: "phones",
		title: "Phones",
		scope: "every",
		terms: PHONES_TERMS,
		Body: PhonesSettingsPage,
	},
	{
		card: "apns",
		title: "Phone pushes",
		hint: "The Apple key each device signs its pushes to your phones with",
		scope: "every",
		terms: APNS_LOGIN_TERMS,
		Body: ApnsKey,
	},
	{
		card: "fcm",
		title: "Android pushes",
		hint: "The Firebase key each device signs its pushes to Android phones with",
		scope: "every",
		terms: FCM_LOGIN_TERMS,
		Body: FcmKey,
	},
	{
		card: "other-agents",
		title: "Other agents",
		scope: "every",
		terms: OTHER_AGENTS_TERMS,
		under: "Between agents",
		Body: OtherAgentsCard,
	},
	{
		card: "grants",
		title: "Grants",
		scope: "every",
		terms: GRANTS_TERMS,
		under: "Between agents",
		Body: GrantsCard,
	},
	{
		card: "new-permissions",
		title: "New permissions",
		scope: "every",
		terms: NEW_PERMISSIONS_TERMS,
		under: "Between agents",
		Body: NewPermissionsCard,
	},
	{
		card: "claude-artifacts",
		title: "claude.ai pages",
		scope: "every",
		terms: CLAUDE_ARTIFACTS_TERMS,
		under: "Outside tools",
		Body: ClaudeArtifactsCard,
	},
	{
		card: "access-keys",
		title: "Access keys",
		scope: "every",
		terms: ACCESS_KEYS_TERMS,
		under: "Outside tools",
		Body: AccessKeysCard,
	},
	{
		card: "app-keys",
		title: "App keys",
		scope: "every",
		terms: APP_KEYS_TERMS,
		under: "Outside tools",
		Body: AppKeysCard,
	},
	{
		card: "remembered-answers",
		title: "Remembered answers",
		scope: "mac",
		terms: REMEMBERED_TERMS,
		under: "Outside tools",
		Body: RememberedAnswersCard,
	},
	{
		card: "full-disk-access",
		title: "Full Disk Access",
		scope: "mac",
		terms: FULL_DISK_ACCESS_TERMS,
		under: "Folders and disks",
		shows: onMac,
		Body: FullDiskAccessSection,
	},
	{
		card: "projects",
		title: "Projects",
		scope: "every",
		terms: PROJECTS_TERMS,
		Body: ProjectsCard,
	},
];

/**
 * Other words people search a card or a view by, which aren't on it, as
 * one line each, in English, as their keys.
 */
export const ALSO: Partial<Record<PageCard | DeviceCardId | OwnView["kind"], string>> = {
	appearance: "Dark mode, light mode",
	updates: "Version, new release",
	privacy: "Telemetry, analytics, statistics, tracking",
	tour: "Tutorial, onboarding, getting started, hints",
	keyboard: "Hotkeys, key bindings",
	"open-in": "VS Code, Cursor, editor",
	"file-editor": "Auto-save, font, code, files",
	notifications: "Alerts, sounds, banners",
	accounts: "Sign in, sign out, credentials, API key",
	"full-disk-access": "Privacy, folders",
	connection: "SSH, Tailscale",
	"new-agents": "Auto mode, full access",
	limits: "Quota, rate limit",
	"agent-memory": "RAM, processor",
	sleep: "Battery, lid",
	pictures: "Images, screenshots",
	terminals: "zsh, bash, fish, PowerShell",
	workspaces: "Docker, containers, Incus",
	network: "Tailscale, Wi-Fi",
	"test-machines": "Simulator, emulator, virtual machine",
	phones: "iPhone, Android, QR code",
	"scheduled-tasks": "Cron, timer, webhook",
	clis: "Update Claude Code, Codex CLI version, new models missing",
};

/** A view of its own the left column lists, or the keyboard shortcuts. */
export type OwnView = {
	readonly kind: "skills" | "scheduled-tasks" | "local-models" | "clis" | "shortcuts";
	readonly title: string;
	readonly hint: string;
	/** As their keys. */
	readonly terms: readonly string[];
};

// Built when asked for, since the key hints depend on the platform.
/** The views of their own, in the left column's order, their titles and hints translated. */
export const ownViews = (): readonly OwnView[] => [
	{
		kind: "skills",
		title: translate("Skills"),
		hint: translate("The skills projects pick from, and the ones every agent gets"),
		terms: SKILLS_LIBRARY_TERMS,
	},
	{
		kind: "scheduled-tasks",
		title: translate("Scheduled tasks"),
		hint: translate(
			"Prompts each device sends to an agent on a timer, a webhook or GitHub events"
		),
		terms: SCHEDULED_TASKS_TERMS,
	},
	{
		kind: "local-models",
		title: translate("Local models"),
		hint: translate(
			"Models each device runs with llama.cpp, and servers such as Ollama it reaches by URL"
		),
		terms: LOCAL_MODELS_TERMS,
	},
	{
		kind: "clis",
		title: translate("Agent CLIs"),
		hint: translate(
			"The versions of Claude, Codex and Cursor on each device, and how they update"
		),
		terms: CLIS_TERMS,
	},
	{
		kind: "shortcuts",
		title: translate("Keyboard shortcuts"),
		hint: translate("The keys MaxHQ listens for. {{keyHint}} shows them over any view.", {
			keyHint: keyHint(SHORTCUTS.shortcuts),
		}),
		terms: [...SHORTCUT_GROUPS, ...shortcutRows().map((row) => row.what)],
	},
];

/** Each login's labels, as their keys, for the search and the guide. */
export const LOGIN_TERMS: Record<LoginPage, readonly string[]> = {
	claude: CLAUDE_LOGIN_TERMS,
	codex: CODEX_LOGIN_TERMS,
	cursor: CURSOR_LOGIN_TERMS,
	openrouter: OPENROUTER_LOGIN_TERMS,
	github: GITHUB_LOGIN_TERMS,
	gitlab: GITLAB_LOGIN_TERMS,
	apns: APNS_LOGIN_TERMS,
};

const translated = (terms: readonly string[]): string[] => terms.map((term) => translate(term));

// What else a card is found by, if anything.
const also = (id: keyof typeof ALSO): string[] => (ALSO[id] ? [translate(ALSO[id])] : []);

/** Everything a search of Settings looks through, translated, from what `view` holds. */
export const buildIndex = (view: ViewState): SearchIndex => {
	const logins: DetailEntry[] = LOGIN_VIEWS.map((login) => ({
		key: `login-${login}`,
		group: "accounts",
		place: { kind: "login", login },
		title: LOGIN_STEPS[login].title,
		terms: [LOGIN_HINT[login], ...translated(LOGIN_TERMS[login])],
	}));
	// A project whose General tab lacks the words but whose Skills tab has
	// them opens on Skills: both share the project's key, General first.
	const projects: DetailEntry[] = listedProjects(view).flatMap((project) => [
		{
			key: project.id,
			group: "projects" as const,
			place: { kind: "project" as const, project: project.id },
			title: project.name,
			terms: [
				...(project.repo ? [project.repo] : []),
				...translated(projectTerms(view, project.id)),
			],
		},
		{
			key: project.id,
			group: "projects" as const,
			place: { kind: "project" as const, project: project.id, tab: "skills" as const },
			title: project.name,
			terms: translated(PROJECT_SKILLS_TERMS),
		},
	]);
	const views: DetailEntry[] = ownViews().map((own) => ({
		key: own.kind,
		group: "views",
		place: { kind: own.kind },
		title: own.title,
		terms: [own.hint, ...translated(own.terms), ...also(own.kind)],
	}));
	return {
		groups: GROUPS.map(({ group, label }) => ({ group, label: translate(label) })),
		cards: PAGE.filter(showsHere).map(({ card, title, hint, terms }) => ({
			card,
			group: groupOf(card),
			title: translate(title),
			terms: [...(hint ? [translate(hint)] : []), ...translated(terms), ...also(card)],
		})),
		details: [...logins, ...projects, ...views],
		devices: accountDevices(view).map(({ device, name }) => ({
			device,
			name,
			cards: deviceCards(view, device).map(({ id, words }) => {
				const [title, ...terms] = words(view, device);
				return { id, title, terms: [...terms, ...also(id)] };
			}),
		})),
	};
};
