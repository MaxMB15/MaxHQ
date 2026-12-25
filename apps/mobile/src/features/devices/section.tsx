// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What every section of a device page shares: the props each takes, a
// padded body for a card's text and buttons, a row of buttons, a line that
// says how an action went, and a hook that runs one action at a time and
// keeps that line.

import * as Clipboard from "expo-clipboard";
import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";

import type { DeviceId } from "@maxhq/shared/bindings";
import { copyLabel, useCopyWith } from "@maxhq/shared/lib/copy";
import type { Note } from "@maxhq/shared/data/failure";
import type { ViewState } from "@maxhq/shared/view/replica";

import { color, size } from "../../theme";
import { Button } from "../../ui/Button";

/** What a device page hands each of its sections. */
export type SectionProps = {
	readonly device: DeviceId;
	readonly name: string;
	/** Whether the device's maxd answers now. */
	readonly live: boolean;
	readonly view: ViewState;
};

export { useAction } from "@maxhq/shared/lib/use-action";
export type { Note } from "@maxhq/shared/data/failure";

/** A card's text and buttons, padded as its rows are. */
export const CardBody = ({ children, first }: { children: ReactNode; first?: boolean }) => (
	<View style={[styles.body, !first && styles.line]}>{children}</View>
);

/** Buttons side by side, wrapping when they don't fit. */
export const Buttons = ({ children }: { children: ReactNode }) => (
	<View style={styles.buttons}>{children}</View>
);

export const NoteLine = ({ note }: { note: Note | null }) =>
	note ? (
		<Text accessibilityLiveRegion="polite" style={[styles.note, note.error && styles.error]}>
			{note.text}
		</Text>
	) : null;

/** A small button that copies `text`, and says for a moment that it did. */
export const CopyTextButton = ({ label, text }: { label: string; text: string }) => {
	const [state, copy] = useCopyWith(Clipboard.setStringAsync);
	return <Button label={copyLabel(state, label)} small onPress={() => copy(text)} />;
};

/** A line of muted text, such as a card's empty state. */
export const Muted = ({ children }: { children: ReactNode }) => (
	<Text style={styles.muted}>{children}</Text>
);

const styles = StyleSheet.create({
	body: { paddingHorizontal: 14, paddingVertical: 12, gap: 8 },
	line: { borderTopColor: color.border, borderTopWidth: StyleSheet.hairlineWidth },
	buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
	note: { color: color.mutedForeground, fontSize: size.meta },
	error: { color: color.errorText },
	muted: { color: color.mutedForeground, fontSize: size.small },
});
