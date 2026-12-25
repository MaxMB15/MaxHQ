// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What every card of a device's settings takes.

import type { DeviceId } from "@maxhq/shared/bindings";
import type { SettingsBlocks } from "@maxhq/shared/settings/device-settings";
import type { DeviceSave } from "@maxhq/shared/settings/use-device-save";
import type { ViewState } from "@maxhq/shared/view/replica";

/** A card's device, how to change its settings, and what can't change now. */
export type DeviceCardProps = {
	readonly device: DeviceId;
	/** The device's name, as the sidebar shows it. */
	readonly name: string;
	/** The device's system. */
	readonly os: string | undefined;
	/** Whether the device's `maxd` answers, so it can take a change. */
	readonly live: boolean;
	readonly view: ViewState;
	readonly saver: DeviceSave;
	readonly why: SettingsBlocks;
};
