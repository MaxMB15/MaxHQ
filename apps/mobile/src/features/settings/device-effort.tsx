// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The effort level new Claude Code and Codex agents on a device start at,
// in its New agents card, on a slider over the levels its logins list, as
// the desktop has it. Until one is picked, each agent starts at the level
// its model runs at when told none, and the slider shows the default
// model's. A vendor shows only once a login of it there lists levels.
// After them, where those agents compact their conversation unless one has
// its own point, with Custom… for a point you type.

import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import type { DeviceId } from "@maxhq/shared/bindings";
import {
	COMPACT_AT_CUSTOM,
	compactAtDefaultFrom,
	compactAtDefaultRows,
	type CompactAtDefaults,
	compactTokens,
} from "@maxhq/shared/settings/compact-at";
import { effortDefaultRows, type EffortDefaults } from "@maxhq/shared/settings/effort-defaults";
import type { ViewState } from "@maxhq/shared/view/replica";

import { color, size } from "../../theme";
import { StepSlider } from "../../ui/StepSlider";
import { CardBody } from "../devices/section";
import { CompactAtRow } from "./compact-at-row";
import { PickRow } from "./device-parts";

export const EffortRows = ({
	view,
	device,
	why,
	off,
	shown,
	onSave,
}: {
	view: ViewState;
	device: DeviceId;
	/** Why the levels can't change now, or null. */
	why: string | null;
	off: boolean;
	shown: EffortDefaults;
	onSave: (change: Partial<EffortDefaults>) => void;
}) =>
	effortDefaultRows(view, device, shown).map(({ vendor, field, title, sub, choices, level }) => (
		<CardBody key={vendor}>
			<View style={styles.text}>
				<Text style={styles.title}>{title}</Text>
				<Text style={styles.sub}>{why ?? sub}</Text>
			</View>
			<StepSlider
				label={title}
				stops={choices}
				value={level ?? ""}
				onPick={(value) => onSave({ [field]: value })}
				disabled={off}
			/>
		</CardBody>
	));

/** Where Claude Code and Codex agents on a device compact, one row each. */
export const CompactAtRows = ({
	why,
	off,
	shown,
	onSave,
}: {
	/** Why the points can't change now, or null. */
	why: string | null;
	off: boolean;
	shown: CompactAtDefaults;
	onSave: (change: Partial<CompactAtDefaults>) => void;
}) => {
	// The row whose Custom… is open, if one is.
	const [typing, setTyping] = useState<keyof CompactAtDefaults | null>(null);
	return compactAtDefaultRows(shown).map(({ vendor, field, title, sub, value, options }) => (
		<View key={vendor}>
			<PickRow
				label={title}
				sub={why ?? sub}
				value={value}
				options={options}
				off={off}
				onPick={(picked) => {
					setTyping(picked === COMPACT_AT_CUSTOM ? field : null);
					if (picked !== COMPACT_AT_CUSTOM)
						onSave({ [field]: compactAtDefaultFrom(picked) });
				}}
			/>
			{typing === field && !off ? (
				<CompactAtRow
					tokens={compactTokens(shown[field])}
					onCancel={() => setTyping(null)}
					onSave={(tokens) => {
						setTyping(null);
						onSave({ [field]: tokens });
					}}
				/>
			) : null}
		</View>
	));
};

const styles = StyleSheet.create({
	text: { gap: 1 },
	title: { color: color.foreground, fontSize: size.small },
	sub: { color: color.mutedForeground, fontSize: size.meta },
});
