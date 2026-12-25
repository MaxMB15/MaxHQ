// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A switch that stays put while it's off limits, such as when the Mac hasn't
// let this phone change the device's settings.

import { StyleSheet, View } from "react-native";

import { Toggle } from "../../ui/Toggle";

/** A switch that ignores taps and dims while `disabled`. */
export const GatedToggle = ({
	label,
	value,
	disabled,
	onChange,
}: {
	label: string;
	value: boolean;
	disabled: boolean;
	onChange: (on: boolean) => void;
}) => (
	<View
		pointerEvents={disabled ? "none" : "auto"}
		accessibilityState={{ disabled }}
		style={disabled && styles.dim}
	>
		<Toggle
			label={label}
			value={value}
			onChange={(on) => {
				if (!disabled) onChange(on);
			}}
		/>
	</View>
);

const styles = StyleSheet.create({
	dim: { opacity: 0.4 },
});
