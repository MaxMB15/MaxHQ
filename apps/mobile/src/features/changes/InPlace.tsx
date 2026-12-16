// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What shows in place of an agent's changes while there are none to list:
// that they're being read, why they can't be, that nothing changed, or the
// repository's own git settings to agree to. A device takes that yes only
// from a phone it lets do everything, so any other phone shows the settings
// and says where to agree.

import { useI18n } from "@maxhq/shared/i18n";

import { StyleSheet, Text, View } from "react-native";
import { useStore } from "zustand";

import type { AgentId } from "@maxhq/shared/bindings";
import { changesNote } from "@maxhq/shared/changes/look";
import type { ChangesReader } from "@maxhq/shared/changes/reader";
import { deviceName } from "@maxhq/shared/view/select";

import { useView } from "../../services";
import { color, font, radius, size } from "../../theme";
import { Button } from "../../ui/Button";
import { tc } from "../macs/wording";
import { NeedsSwitch, useLetsPhone } from "../phone/everything";
import { useAgentDevice } from "./use-changes";

/** A line, with Try again when reading again may help. */
export const Note = ({ text, onRetry }: { text: string; onRetry?: () => void }) => {
	const { t } = useI18n();
	return (
		<View style={styles.note} accessibilityLiveRegion="polite">
			<Text style={styles.noteText}>{text}</Text>
			{onRetry ? <Button small label={t("Try again")} onPress={onRetry} /> : null}
		</View>
	);
};

const TrustCard = ({
	settings,
	where,
	lets,
	onAgree,
}: {
	settings: readonly string[];
	where: string;
	/** Whether the device takes a yes from this phone. */
	lets: boolean;
	onAgree: () => void;
}) => {
	const { t } = useI18n();
	return (
		<View style={styles.card}>
			<Text style={styles.title} accessibilityRole="header">
				{t("Showing the changes can run programs")}
			</Text>
			<Text style={styles.risk}>
				{t(
					"This repository's own git settings name programs or places that git uses to show changes. They would run on {{device}} as you, outside the agent's sandbox, and an agent can write these settings. Go on only if you know them.",
					{ device: where }
				)}
			</Text>
			<View accessibilityLabel={t("Git settings")} style={styles.settings}>
				{settings.map((setting) => (
					<Text key={setting} selectable style={styles.setting}>
						{setting}
					</Text>
				))}
			</View>
			<Button
				label={t("Show the changes")}
				tone="primary"
				disabled={!lets}
				onPress={onAgree}
			/>
			{lets ? (
				<Text style={styles.small}>
					{t("Asks again when one of these settings changes.")}
				</Text>
			) : (
				<View>
					<NeedsSwitch />
					<Text style={styles.small}>
						{tc("Or agree to them in MaxHQ on the Mac, and see the changes there.")}
					</Text>
				</View>
			)}
		</View>
	);
};

/** What to show in place of the files, or nothing when there are some. */
export const InPlace = ({ agent, reader }: { agent: AgentId; reader: ChangesReader }) => {
	const { t } = useI18n();
	const state = useStore(reader.store);
	const device = useAgentDevice(agent);
	const lets = useLetsPhone(device);
	const where = useView((s) => (device ? deviceName(s.view, device) : t("this device")));
	if (state.shown?.kind === "needs_trust")
		return (
			<TrustCard
				settings={state.shown.settings}
				where={where}
				lets={lets}
				onAgree={reader.agree}
			/>
		);
	const note = changesNote(state, where);
	return note ? (
		<Note text={note.text} onRetry={note.retry ? reader.refresh : undefined} />
	) : null;
};

/** Why the last read failed, over the changes from the one before, which stay. */
export const ReadError = ({ reader }: { reader: ChangesReader }) => {
	const { t } = useI18n();
	const error = useStore(reader.store, (s) => (s.shown === null ? null : s.error));
	if (error === null) return null;
	return (
		<View style={styles.error} accessibilityRole="alert">
			<Text style={styles.errorText}>{error}</Text>
			<Button small label={t("Try again")} onPress={reader.refresh} />
		</View>
	);
};

const styles = StyleSheet.create({
	note: { alignItems: "center", gap: 12, paddingHorizontal: 24, paddingVertical: 40 },
	noteText: { color: color.mutedForeground, fontSize: size.small, textAlign: "center" },
	card: {
		gap: 12,
		margin: 14,
		padding: 14,
		borderRadius: radius.lg,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.border,
		backgroundColor: color.card,
	},
	title: { color: color.foregroundStrong, fontSize: size.heading, fontWeight: "600" },
	risk: { color: color.foreground, fontSize: size.small, lineHeight: 19 },
	settings: {
		gap: 6,
		paddingHorizontal: 10,
		paddingVertical: 8,
		borderRadius: radius.sm,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.track,
		backgroundColor: color.subpanel,
	},
	setting: { color: color.foreground, fontFamily: font.mono, fontSize: size.meta },
	small: { color: color.mutedForeground, fontSize: size.small, marginTop: 6 },
	error: {
		flexDirection: "row",
		alignItems: "center",
		gap: 12,
		paddingHorizontal: 14,
		paddingVertical: 8,
		borderBottomColor: color.border,
		borderBottomWidth: StyleSheet.hairlineWidth,
	},
	errorText: { flex: 1, color: color.errorText, fontSize: size.meta },
});
