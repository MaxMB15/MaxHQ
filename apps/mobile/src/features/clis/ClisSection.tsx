// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Agent CLIs page of Settings, as the desktop's: how every device's
// CLIs stand in a line, then a card for each device. The device a push was
// about comes first.

import { useI18n } from "@maxhq/shared/i18n";

import { StyleSheet, Text } from "react-native";

import type { DeviceId } from "@maxhq/shared/bindings";
import { cliDevices, clisLine } from "@maxhq/shared/fleet/clis";

import { useView } from "../../services";
import { color, size } from "../../theme";
import { DeviceCliCard } from "./DeviceClis";

export const ClisSection = ({ first }: { first?: DeviceId }) => {
	useI18n();
	const view = useView((s) => s.view);
	const devices = cliDevices(view).sort(
		(a, b) => Number(b.device === first) - Number(a.device === first)
	);
	return (
		<>
			<Text accessibilityLiveRegion="polite" style={styles.line}>
				{clisLine(view)}
			</Text>
			{devices.map(({ device, name }) => (
				<DeviceCliCard key={device} device={device} name={name} view={view} />
			))}
		</>
	);
};

const styles = StyleSheet.create({
	line: { color: color.foreground, fontSize: size.small, paddingHorizontal: 2 },
});
