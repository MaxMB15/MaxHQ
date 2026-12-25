// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a device's settings page works out without React Native: what it
// shows while a save is on its way, what a number field holds while you
// type, which cards the device gets besides the ones every device has, what
// the row for an agent that needs access it doesn't have shows, and which
// phones this one may sign out.

import type { DeviceId, MissingAccess, PhoneId, PhoneSession } from "@maxhq/shared/bindings";
import { isThisMac, listsAppKeys } from "@maxhq/shared/settings/app-keys";
import { runsChatgpt } from "@maxhq/shared/settings/chatgpt-sessions";
import {
	type DeviceFields,
	keepsAwake,
	readsCursorUsage,
	type SettingsWhy,
} from "@maxhq/shared/settings/device-settings";
import { knowsMissingAccess, MISSING_ACCESS } from "@maxhq/shared/settings/missing-access";
import { offersSkills } from "@maxhq/shared/skills/library";
import type { ViewState } from "@maxhq/shared/view/replica";

/** What you typed in a number field, and the value it held when you started. */
export type Typed = { readonly text: string; readonly from: number };

/**
 * What you typed and haven't saved, or null. Typing from before a save
 * elsewhere is dropped, not saved over it.
 */
export const draftOf = (typed: Typed | null, value: number): string | null =>
	typed && typed.from === value ? typed.text : null;

/** The cards only some devices get. */
export type SomeCards = {
	/** Sleep, on a device whose `maxd` keeps it awake. */
	readonly sleep: boolean;
	/** Cursor usage, on a device whose `maxd` reads it. */
	readonly cursor: boolean;
	/** The ChatGPT app's Codex sessions, on a device you'd run that app on. */
	readonly chatgpt: boolean;
	/** New workspaces, on a device with Incus. */
	readonly workspaces: boolean;
	readonly library: boolean;
	readonly network: boolean;
	readonly appKeys: boolean;
};

/** What the row for an agent that needs access it doesn't have shows. */
export type MissingAccessRow = {
	readonly value: MissingAccess;
	/** Why it can't change now, or what the choice does. */
	readonly sub: string;
};

/**
 * The row's choice and line. A `maxd` from before the setting refuses such
 * calls, so the row shows Refuse there, with why it can't change.
 */
export const missingAccessRow = (
	view: ViewState,
	device: DeviceId,
	shown: DeviceFields,
	why: Pick<SettingsWhy, "access">
): MissingAccessRow => {
	const value = knowsMissingAccess(view, device) ? shown.missing_access : "refuse";
	const choice = MISSING_ACCESS.find((one) => one.value === value) ?? MISSING_ACCESS[0]!;
	return { value, sub: why.access ?? choice.detail };
};

export const someCards = (view: ViewState, device: DeviceId): SomeCards => {
	const record = view.tables.device.get(device);
	return {
		sleep: keepsAwake(view, device),
		cursor: readsCursorUsage(view, device),
		chatgpt: runsChatgpt(view, device),
		workspaces: Boolean(record?.workspace_host),
		library: offersSkills(view, device),
		network: view.tables.network_access.has(device),
		appKeys: isThisMac(view, device) || listsAppKeys(view, device),
	};
};

/**
 * Whether this phone, `phone`, may revoke `session`: its own, or any while
 * the device `lets` it do everything.
 */
export const mayRevoke = (session: PhoneSession, phone: PhoneId | null, lets: boolean): boolean =>
	lets || session.phone === phone;
