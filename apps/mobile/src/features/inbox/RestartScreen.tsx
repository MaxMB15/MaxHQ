// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The agents a restart of a device cut off, which a tap on the restart's
// one push opens: those that wait for you first, then those that carry on
// by themselves, as the desktop's list shows them. A row opens its agent.

import { useI18n } from "@maxhq/shared/i18n";

import { useMemo } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import {
	RESTART_WORDS,
	type RestartRow,
	restartList,
	restartOf,
	restartText,
	restartTitle,
} from "@maxhq/shared/notices/restart";
import { useNow } from "@maxhq/shared/lib/clock";
import { formatAgo } from "@maxhq/shared/status/format";

import type { ScreenProps } from "../../navigation";
import { useView } from "../../services";
import { color, radius, size, TOUCH } from "../../theme";
import { Button } from "../../ui/Button";
import { Header } from "../../ui/Header";
import { Chevron } from "../../ui/Icon";

const Section = ({
	label,
	hint,
	rows,
	onOpen,
}: {
	label: string;
	hint: string;
	rows: readonly RestartRow[];
	onOpen: (row: RestartRow) => void;
}) =>
	rows.length === 0 ? null : (
		<View style={styles.section}>
			<Text accessibilityRole="header" style={styles.label}>
				{label}
			</Text>
			<Text style={styles.hint}>{hint}</Text>
			<View style={styles.rows}>
				{rows.map((row) => (
					<Pressable
						key={row.agent}
						accessibilityRole="button"
						accessibilityState={{ disabled: row.gone }}
						disabled={row.gone}
						onPress={() => onOpen(row)}
						style={({ pressed }) => [styles.row, pressed && styles.pressed]}
					>
						<Text numberOfLines={1} style={[styles.title, row.gone && styles.gone]}>
							{row.title}
						</Text>
						{row.gone ? null : <Chevron size={14} dir="right" />}
					</Pressable>
				))}
			</View>
		</View>
	);

export const RestartScreen = ({ navigation, route }: ScreenProps<"Restart">) => {
	const { t } = useI18n();

	const { device } = route.params;
	const view = useView((s) => s.view);
	const now = useNow(60_000);
	const shown = useMemo(() => restartOf(view, device), [view, device]);
	const list = useMemo(() => (shown ? restartList(view, shown.restart) : null), [view, shown]);
	const close = () => navigation.goBack();
	const open = (row: RestartRow) => navigation.replace("Agent", { agent: row.agent });
	return (
		<View style={styles.screen}>
			<Header
				title={restartTitle(view, device)}
				sheet
				back={{ label: t("Close"), onPress: close, close: true }}
			/>
			<ScrollView contentContainerStyle={styles.content}>
				{shown && list ? (
					<>
						<Text style={styles.body}>
							{`${restartText(shown.restart.resumed.length, shown.restart.stopped.length)} ${formatAgo(shown.restart.at, now)}`}
						</Text>
						<Section
							label={RESTART_WORDS.waiting}
							hint={RESTART_WORDS.waitingHint}
							rows={list.waiting}
							onOpen={open}
						/>
						<Section
							label={RESTART_WORDS.carrying}
							hint={RESTART_WORDS.carryingHint}
							rows={list.carrying}
							onOpen={open}
						/>
					</>
				) : (
					<Text style={styles.body}>{RESTART_WORDS.none}</Text>
				)}
				<Button label={t("Close")} onPress={close} />
			</ScrollView>
		</View>
	);
};

const styles = StyleSheet.create({
	screen: { flex: 1, backgroundColor: color.background },
	content: { padding: 14, gap: 18, paddingBottom: 40 },
	body: { color: color.secondaryForeground, fontSize: size.small, lineHeight: 19 },
	section: { gap: 4 },
	label: { color: color.mutedForeground, fontSize: size.tiny, fontWeight: "600" },
	hint: { color: color.subtleForeground, fontSize: size.tiny },
	rows: {
		marginTop: 6,
		borderRadius: radius.md,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.border,
		backgroundColor: color.card,
		overflow: "hidden",
	},
	row: {
		minHeight: TOUCH,
		flexDirection: "row",
		alignItems: "center",
		gap: 8,
		paddingHorizontal: 12,
	},
	pressed: { backgroundColor: color.secondary },
	title: { flex: 1, minWidth: 0, color: color.foreground, fontSize: size.body },
	gone: { color: color.subtleForeground },
});
