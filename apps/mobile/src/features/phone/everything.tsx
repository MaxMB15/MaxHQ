// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Some requests a device's maxd takes from a phone only when the Mac turned
// on "Let this phone do everything" for it there, such as starting an
// agent. Screens keep those actions in view, off until the switch is on,
// with a line under them that says where to turn it on.

import { useCallback, useState } from "react";
import { StyleSheet, Text } from "react-native";

import type { DeviceId, PhoneId } from "@maxhq/shared/bindings";
import { useI18n } from "@maxhq/shared/i18n";
import { letsPhone } from "@maxhq/shared/settings/phones";
import type { ViewState } from "@maxhq/shared/view/replica";

import type { PhoneCalls } from "../../data/native-source";
import { samplePhone } from "../../data/sample-phone";
import { useServices, useView } from "../../services";
import { color, size } from "../../theme";
import { tc } from "../macs/wording";

/**
 * This phone's ID, or null off the phone's core, where nothing is gated
 * unless the sample build asks for the switch off.
 */
const usePhoneId = (): PhoneId | null => {
	const { phone } = useServices();
	const [id] = useState(() => {
		if (phone === null) return samplePhone();
		const key = phone.phoneKey();
		return key.status === "ok" ? key.data.phone : null;
	});
	return id;
};

// Whether `device` takes the gated requests of the phone `id`. With no phone
// to name, only a build on sample data may.
const lets = (
	view: ViewState,
	phone: PhoneCalls | null,
	id: PhoneId | null,
	device: DeviceId
): boolean => (id === null ? phone === null : letsPhone(view, id, device));

/**
 * Whether `device` takes this phone's gated requests. With no device yet,
 * it doesn't. Off the phone's core, such as with the sample data, it does.
 */
export const useLetsPhone = (device: DeviceId | null): boolean => {
	const { phone } = useServices();
	const id = usePhoneId();
	return useView((s) => device !== null && lets(s.view, phone, id, device));
};

/**
 * Whether each device takes this phone's gated requests, as `useLetsPhone`
 * says for one device, for the pages that list several. Off the phone's
 * core, such as with the sample data, every device does.
 */
export const useLetsEach = (): ((device: DeviceId) => boolean) => {
	const { phone } = useServices();
	const id = usePhoneId();
	const view = useView((s) => s.view);
	return (device) => lets(view, phone, id, device);
};

/**
 * Tells whether a device takes this phone's gated requests at the moment
 * it's asked, for code that outlives a render. The call keeps its identity.
 */
export const useLetsNow = (): ((device: DeviceId) => boolean) => {
	const { phone, view } = useServices();
	const id = usePhoneId();
	return useCallback(
		(device) => lets(view.getState().view, phone, id, device),
		[id, phone, view]
	);
};

/** The line under an action the switch keeps off. */
export const NeedsSwitch = () => {
	useI18n();
	return (
		<Text style={styles.hint}>
			{tc(
				"To do this from the phone, turn on Let this phone do everything for this device in the Mac's Settings, under Phones."
			)}
		</Text>
	);
};

const styles = StyleSheet.create({
	hint: { color: color.mutedForeground, fontSize: size.small, marginTop: 6 },
});
