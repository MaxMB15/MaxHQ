// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Where in Settings a link goes, and where each card sits. Settings shows
// one group at a time, a device's settings under tabs of their own, and a
// few views in place of the group: the logins, a project's settings, the
// skills library, scheduled tasks, local models and the agent CLIs. A link
// names a card, not the group or tab that shows it, so a card can move
// without breaking one. Links from before, such as maxhq://settings/editor
// or maxhq://device/{device}/idle, name the pages and device cards there
// were then. The tables here send each of them to where it lives now, so an
// old link in a note or an answer still works.

import type { LoginPage } from "../settings/login-steps";

/** The groups of Settings, in the left column's order. */
export const SETTINGS_GROUPS = [
	"general",
	"chat",
	"notifications",
	"actions",
	"accounts",
	"devices",
	"phones",
	"permissions",
	"projects",
] as const;

export type SettingsGroup = (typeof SETTINGS_GROUPS)[number];

// The cards outside the device tabs, in order, each with the group it's in.
const PAGE_SPOTS = {
	appearance: "general",
	updates: "general",
	privacy: "general",
	tour: "general",
	keyboard: "general",
	memory: "general",
	composer: "chat",
	speech: "chat",
	"open-in": "chat",
	"file-editor": "chat",
	"above-conversation": "chat",
	"in-conversation": "chat",
	sidebar: "chat",
	dispatcher: "chat",
	notifications: "notifications",
	badge: "notifications",
	colors: "notifications",
	"needs-you": "actions",
	"action-timing": "actions",
	approvals: "actions",
	accounts: "accounts",
	"cursor-usage": "accounts",
	phones: "phones",
	apns: "phones",
	fcm: "phones",
	"other-agents": "permissions",
	grants: "permissions",
	"new-permissions": "permissions",
	"claude-artifacts": "permissions",
	"access-keys": "permissions",
	"app-keys": "permissions",
	"remembered-answers": "permissions",
	"full-disk-access": "permissions",
	projects: "projects",
} as const satisfies Readonly<Record<string, SettingsGroup>>;

export type PageCard = keyof typeof PAGE_SPOTS;

/** The cards outside the device tabs, in order. */
export const PAGE_CARDS = Object.keys(PAGE_SPOTS) as readonly PageCard[];

/** The group that shows `card`. */
export const groupOf = (card: PageCard): SettingsGroup => PAGE_SPOTS[card];

/** The tabs of a device's settings, in order. */
export const DEVICE_TABS = [
	"overview",
	"agents",
	"files",
	"resources",
	"network",
	"test-machines",
] as const;

export type DeviceTab = (typeof DEVICE_TABS)[number];

// A device's cards, in order, each with the tab it's in.
const DEVICE_SPOTS = {
	status: "overview",
	library: "overview",
	connection: "overview",
	"new-agents": "agents",
	limits: "agents",
	"priority-list": "agents",
	settling: "agents",
	"outside-sessions": "agents",
	resets: "agents",
	placement: "agents",
	alerts: "agents",
	"setup-tokens": "agents",
	worktrees: "files",
	checkouts: "files",
	"clean-up": "files",
	"saved-files": "files",
	attachments: "files",
	pictures: "files",
	idle: "resources",
	"agent-memory": "resources",
	sleep: "resources",
	terminals: "resources",
	workspaces: "resources",
	history: "resources",
	network: "network",
	"gitlab-reads": "network",
	"gitlab-containers": "network",
	"remembered-addresses": "network",
	"test-machines": "test-machines",
} as const satisfies Readonly<Record<string, DeviceTab>>;

export type DeviceCardId = keyof typeof DEVICE_SPOTS;

/** A device's cards, in order. */
export const DEVICE_CARDS = Object.keys(DEVICE_SPOTS) as readonly DeviceCardId[];

/** The tab that shows `card`. */
export const tabOf = (card: DeviceCardId): DeviceTab => DEVICE_SPOTS[card];

/**
 * A fold, by the name its open state is kept under: Advanced, one at the
 * end of a device tab, or a phone key's own.
 */
export type SettingsFold = DeviceTab | "apns" | "fcm";

// The cards that sit in a fold, since most people never change them.
const FOLDS: Partial<Record<PageCard | DeviceCardId, SettingsFold>> = {
	connection: "overview",
	resets: "agents",
	placement: "agents",
	alerts: "agents",
	"setup-tokens": "agents",
	pictures: "files",
	history: "resources",
	"remembered-addresses": "network",
	apns: "apns",
	fcm: "fcm",
};

/** The fold `card` sits in, or null when it always shows. */
export const foldOf = (card: PageCard | DeviceCardId): SettingsFold | null => FOLDS[card] ?? null;

/** The logins that open as views of their own. The Apple push key is in Phones. */
export type LoginView = Exclude<LoginPage, "apns">;

export const LOGIN_VIEWS: readonly LoginView[] = [
	"claude",
	"codex",
	"cursor",
	"openrouter",
	"github",
	"gitlab",
];

/** A project's tabs in Settings. */
export type SettingsProjectTab = "general" | "skills";

/** A view of its own inside Settings, in place of the group, with a Back button. */
export type SettingsDetail =
	| { readonly kind: "login"; readonly login: LoginView; readonly device?: string }
	| { readonly kind: "project"; readonly project: string; readonly tab?: SettingsProjectTab }
	| { readonly kind: "skills" }
	| { readonly kind: "scheduled-tasks" }
	| { readonly kind: "local-models"; readonly device?: string }
	/** Every device's agent CLIs, scrolled to `device`'s when it's given. */
	| { readonly kind: "clis"; readonly device?: string };

/** A place in Settings. */
export type SettingsPlace =
	| SettingsDetail
	/** A group, or a card in one. */
	| { readonly kind: "page"; readonly at: SettingsGroup | PageCard }
	/**
	 * A device's settings, at a card or on the tab you were on. No device
	 * means this Mac.
	 */
	| {
			readonly kind: "device";
			readonly device: string | null;
			readonly card: DeviceCardId | null;
	  }
	/** The keyboard shortcuts, which show over any view. */
	| { readonly kind: "shortcuts" };

/** Where each page of the Settings from before went, unless it kept its name. */
export const OLD_SETTINGS_PAGES: Readonly<Record<string, SettingsGroup | PageCard>> = {
	editor: "open-in",
	"agent-tools": "permissions",
	prompts: "actions",
};

/**
 * Where each card of a device's page from before went, unless it kept its
 * name: most to another card of the device's, and one that covers every
 * device to a group's.
 */
export const OLD_DEVICE_CARDS: Readonly<Record<string, DeviceCardId | PageCard>> = {
	inbox: "settling",
	resources: "idle",
	memory: "agent-memory",
	"test-hosts": "test-machines",
	cursor: "cursor-usage",
};

// The views a link opens by their names alone.
const OWN_VIEWS = ["skills", "scheduled-tasks", "local-models", "clis", "shortcuts"] as const;

const isIn = <T extends string>(list: readonly T[], value: string): value is T =>
	(list as readonly string[]).includes(value);

// What `name` is called now, by a table of the names that changed.
const nowIn = <T extends string>(table: Readonly<Record<string, T>>, name: string): string =>
	Object.hasOwn(table, name) ? table[name]! : name;

// The place of the card a link names on `device`, if there's one by that name.
const cardPlace = (device: string | null, name: string): SettingsPlace | null => {
	const card = nowIn(OLD_DEVICE_CARDS, name);
	if (isIn(DEVICE_CARDS, card)) return { kind: "device", device, card };
	return isIn(PAGE_CARDS, card) ? { kind: "page", at: card } : null;
};

/**
 * The place maxhq://settings/{name} opens: a group, a card, a view of its
 * own or a page from before, on this Mac for a card each device has. Null
 * for maxhq://settings itself, and for a name Settings doesn't know: both
 * open Settings where you left it.
 */
export const settingsPlace = (name: string | null): SettingsPlace | null => {
	if (name === null) return null;
	if (isIn(OWN_VIEWS, name)) return { kind: name };
	if (isIn(LOGIN_VIEWS, name)) return { kind: "login", login: name };
	const at = nowIn(OLD_SETTINGS_PAGES, name);
	if (isIn(PAGE_CARDS, at) || isIn(SETTINGS_GROUPS, at)) return { kind: "page", at };
	return cardPlace(null, name);
};

/**
 * The place maxhq://device/{device}/{card} opens: the device's tab at the
 * card, or a group's card for one that covers every device. A card
 * Settings doesn't know opens the device's settings.
 */
export const deviceCardPlace = (device: string, card: string): SettingsPlace =>
	cardPlace(device, card) ?? { kind: "device", device, card: null };
