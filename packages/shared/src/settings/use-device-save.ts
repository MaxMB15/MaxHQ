// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Changing a device's settings, the same on every client: what the page
// shows, which is your pick until the device answers, the save that sends
// them all with one changed, and the note beside the setting you changed.
// A save holds every setting, so two quick picks must not lose one another:
// the page keeps all you picked while the device still reports an earlier
// one, and the saves go out one after the other.

import { useRef, useState } from "react";

import type { DeviceId } from "../bindings";
import { failureOf, type Note } from "../data/failure";
import type { DataSource } from "../data/source";
import { t } from "../i18n";
import { useNote } from "../lib/use-note";
import type { ViewState } from "../view/replica";
import { type DeviceFields, deviceSettingsOf, sameDeviceFields } from "./device-settings";

/** What you just picked, and what the device may still report on its way there. */
export type Pending = {
	readonly fields: DeviceFields;
	/** The settings the device had before your first pick, then each pick sent since. */
	readonly passed: readonly DeviceFields[];
};

/** Whether the device still reports settings from before your last pick. */
const onItsWay = (pending: Pending, current: DeviceFields): boolean =>
	pending.passed.some((passed) => sameDeviceFields(passed, current));

/**
 * What you just picked while the device still reports what it had before,
 * or one of the picks before it, and what it reports from then on.
 */
export const shownFields = (pending: Pending | null, current: DeviceFields): DeviceFields =>
	pending && onItsWay(pending, current) ? pending.fields : current;

/** The picks with `fields` as the last one. */
export const withPick = (
	pending: Pending | null,
	current: DeviceFields,
	fields: DeviceFields
): Pending => ({
	fields,
	passed: pending && onItsWay(pending, current) ? [...pending.passed, pending.fields] : [current],
});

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
	// The save on its way, which the next one waits for.
	const last = useRef<Promise<unknown> | null>(null);
	const [sending, setSending] = useState(0);
	const { said, say } = useNote<At>();
	const shown = shownFields(pending, current);
	// Your last pick is gone once the device has it, or moved on, also when it moves back.
	if (
		pending &&
		(shown !== pending.fields || (sending === 0 && sameDeviceFields(shown, current)))
	)
		setPending(null);
	const save = async (at: At, change: Partial<DeviceFields>) => {
		const fields = { ...shown, ...change };
		if (sameDeviceFields(fields, shown)) return say(at, null);
		const picked = withPick(pending, current, fields);
		// A pick made since holds this one, so only that one's failure drops it.
		const drop = () => setPending((now) => (now === picked ? null : now));
		setPending(picked);
		setSending((count) => count + 1);
		say(at, { text: t("Saving"), error: false });
		const send = () => source.setDeviceSettings({ device, ...fields });
		const sent = last.current ? last.current.then(send) : send();
		const settled = sent.catch(() => undefined);
		last.current = settled;
		try {
			const failure = failureOf(await sent);
			if (failure) drop();
			say(
				at,
				failure
					? { text: failure, error: true }
					: { text: t("Saved"), error: false, passing: true }
			);
		} catch (error) {
			console.warn("Couldn't save the device settings", error);
			drop();
			say(at, { text: t("Couldn't save it. Try again."), error: true });
		} finally {
			if (last.current === settled) last.current = null;
			setSending((count) => count - 1);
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
