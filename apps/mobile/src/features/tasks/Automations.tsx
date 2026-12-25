// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Automations under an agent's header, as the desktop's: the scheduled
// tasks that send this agent their prompt, each with when it runs next, a
// switch that pauses it and Run now. It shows only when a task targets the
// agent, as one line that opens to them, so the conversation keeps its room.
// A task's name opens it in the editor.

import { formatNumber, useI18n } from "@maxhq/shared/i18n";

import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import type { Agent } from "@maxhq/shared/bindings";
import { useNow } from "@maxhq/shared/lib/clock";
import { localZone } from "@maxhq/shared/tasks/draft";
import { withPeriod } from "@maxhq/shared/status/format";
import {
	checkLine,
	checkTitle,
	isDone,
	nextRunLine,
	scheduleLine,
} from "@maxhq/shared/tasks/format";
import { type HomedTask, tasksTargeting } from "@maxhq/shared/tasks/place";

import type { Screens } from "../../navigation";
import { useSteadyView } from "../../services";
import { color, font, size } from "../../theme";
import { Button } from "../../ui/Button";
import { Chevron } from "../../ui/Icon";
import { Toggle } from "../../ui/Toggle";
import { useTaskRow } from "./actions";

// The line is shorter than a finger, so it takes taps a little past itself.
const SLOP = 12;

const Automation = ({ homed: { task, home } }: { homed: HomedTask }) => {
	const { t } = useI18n();

	const navigation = useNavigation<NativeStackNavigationProp<Screens>>();
	const now = useNow(30_000);
	const row = useTaskRow(task, home);
	const check = checkLine(task);
	return (
		<View style={styles.automation}>
			<View style={styles.line}>
				<Pressable
					accessibilityRole="button"
					accessibilityHint={t("Edit task")}
					onPress={() => navigation.navigate("TaskEditor", { task: task.id, home })}
					style={({ pressed }) => [styles.text, pressed && styles.pressed]}
				>
					<Text style={styles.name} numberOfLines={1}>
						{task.name}
					</Text>
					<Text style={styles.when} numberOfLines={2}>
						{withPeriod(scheduleLine(task.trigger, now, localZone()))}{" "}
						{nextRunLine(task, now)}
					</Text>
				</Pressable>
				<Button
					small
					label={row.run === "started" ? t("Started") : t("Run now")}
					hint={t("Run {{name}} now", { name: task.name })}
					disabled={row.run !== "ready"}
					onPress={() => void row.runNow()}
				/>
				{isDone(task) ? null : (
					<Toggle
						label={t("{{name}} on", { name: task.name })}
						value={task.enabled}
						onChange={(on) => void row.setEnabled(on)}
					/>
				)}
			</View>
			{/* All of it, since the switch approves it and Run now runs it. */}
			{check ? (
				<Text style={styles.when}>
					{checkTitle(task)}:{" "}
					<Text selectable style={styles.check}>
						{check}
					</Text>
				</Text>
			) : null}
			{row.failure ? (
				<Text style={styles.failed} accessibilityRole="alert">
					{row.failure}
				</Text>
			) : null}
		</View>
	);
};

/** The tasks that reach an agent, or nothing when none does. */
export const Automations = ({ agent }: { agent: Agent }) => {
	const { t } = useI18n();

	const view = useSteadyView();
	const homed = tasksTargeting(view, agent.id);
	const [open, setOpen] = useState(false);
	if (homed.length === 0) return null;
	return (
		<View style={styles.section}>
			<Pressable
				accessibilityRole="button"
				accessibilityState={{ expanded: open }}
				hitSlop={SLOP}
				onPress={() => setOpen((was) => !was)}
				style={({ pressed }) => [styles.head, pressed && styles.pressed]}
			>
				<Chevron dir={open ? "down" : "right"} size={11} />
				<Text style={styles.heading}>{t("Automations")}</Text>
				<Text style={styles.count}>{formatNumber(homed.length)}</Text>
			</Pressable>
			{open ? homed.map((h) => <Automation key={h.task.id} homed={h} />) : null}
		</View>
	);
};

const styles = StyleSheet.create({
	section: {
		gap: 4,
		paddingHorizontal: 14,
		paddingVertical: 8,
		borderBottomWidth: StyleSheet.hairlineWidth,
		borderBottomColor: color.border,
	},
	head: { flexDirection: "row", alignItems: "center", gap: 6 },
	count: { color: color.mutedForeground, fontSize: size.pill, fontWeight: "600" },
	heading: {
		color: color.mutedForeground,
		fontSize: size.pill,
		fontWeight: "600",
		letterSpacing: 0.5,
		textTransform: "uppercase",
	},
	automation: { gap: 2 },
	line: { flexDirection: "row", alignItems: "center", gap: 10 },
	text: { flex: 1, minWidth: 0, minHeight: 44, justifyContent: "center" },
	pressed: { opacity: 0.6 },
	name: { color: color.foreground, fontSize: size.small, fontWeight: "600" },
	when: { color: color.mutedForeground, fontSize: size.meta },
	check: { fontFamily: font.mono, fontSize: size.tiny },
	failed: { color: color.errorText, fontSize: size.meta },
});
