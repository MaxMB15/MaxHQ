// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Changing a device's settings, the same on every client: what the page
// shows, which is your pick until the device answers, the save that sends
// them all with one changed, and the note beside the setting you changed.

import { useState } from "react";

import type { DeviceId } from "../bindings";
import { failureOf, type Note } from "../data/failure";
import type { DataSource } from "../data/source";
import { t } from "../i18n";
import { useNote } from "../lib/use-note";
import type { ViewState } from "../view/replica";
import { type DeviceFields, deviceSettingsOf, sameDeviceFields } from "./device-settings";

/** What you just picked, and the settings the device had then. */
export type Pending = { readonly fields: DeviceFields; readonly from: DeviceFields };

/** What you just picked, until the view moves on from what it had then. */
export const shownFields = (pending: Pending | null, current: DeviceFields): DeviceFields =>
	pending && sameDeviceFields(pending.from, current) ? pending.fields : current;

/** A setting, or one inside it, such as `auto_settle_days` or `network.port`. */
export type SettingPath = keyof DeviceFields | `${keyof DeviceFields}.${string}`;

/** One device's settings as you change them. */
export type DeviceSave<At extends string = SettingPath> = {
	/** The settings as the page shows them, with what you just picked. */
	readonly shown: DeviceFields;
	/** Sends every setting with `change` in it, and says beside `at` how it went. */
	readonly save: (at: At, change: Partial<DeviceFields>) => Promise<void>;
	/** Says why what you typed for `at` can't be saved, or nothing once it's gone. */
	readonly reject: (at: At, reason: string | null) => void;
	/** The note beside `at`, if the last one was about it. */
	readonly noteFor: (at: At) => Note | null;
};

/** Changes `device`'s settings one at a time. */
export const useDeviceSave = <At extends string = SettingPath>(
	source: DataSource,
	view: ViewState,
	device: DeviceId
): DeviceSave<At> => {
	const current = deviceSettingsOf(view, device);
	const [pending, setPending] = useState<Pending | null>(null);
	const { said, say } = useNote<At>();
	const shown = shownFields(pending, current);
	// Once the device moved on your pick is gone, also when it moves back.
	if (pending && shown !== pending.fields) setPending(null);
	const save = async (at: At, change: Partial<DeviceFields>) => {
		const fields = { ...shown, ...change };
		if (sameDeviceFields(fields, shown)) return say(at, null);
		setPending({ fields, from: current });
		say(at, { text: t("Saving"), error: false });
		try {
			const failure = failureOf(await source.setDeviceSettings({ device, ...fields }));
			if (failure) setPending(null);
			say(
				at,
				failure
					? { text: failure, error: true }
					: { text: t("Saved"), error: false, passing: true }
			);
		} catch (error) {
			console.warn("Couldn't save the device settings", error);
			setPending(null);
			say(at, { text: t("Couldn't save it. Try again."), error: true });
		}
	};
	return {
		shown,
		save,
		reject: (at, reason) => say(at, reason === null ? null : { text: reason, error: true }),
		noteFor: (at) => (said?.at === at ? said.note : null),
	};
};

/** One part of the settings that holds several, such as the network or GitLab. */
export type PartSave<Part extends keyof DeviceFields> = {
	/** The note beside one setting of the part, or about all of it. */
	readonly noteFor: (key?: string) => Note | null;
	/** Saves the part for the setting that changed in it, or for all of it, as a reset does. */
	readonly save: (value: DeviceFields[Part], key?: string) => void;
};

/** The part `part` of `saver`, for a card that shows only that. */
export const savePart = <Part extends keyof DeviceFields>(
	saver: DeviceSave,
	part: Part
): PartSave<Part> => {
	const at = (key?: string): SettingPath => (key === undefined ? part : `${part}.${key}`);
	return {
		noteFor: (key) => saver.noteFor(at(key)),
		save: (value, key) => void saver.save(at(key), { [part]: value } as Partial<DeviceFields>),
	};
};
