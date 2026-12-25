// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A Claude plan's resets on the Usage screen: the ones you noted on the
// desktop, and Use a reset…, which opens Claude's Usage page. Coming back
// to the app checks the usage, and a limit that was refilled says so.

import { useEffect, useState } from "react";
import { AppState, Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { useStore } from "zustand";

import type { Timestamp } from "@maxhq/shared/bindings";
import { useI18n } from "@maxhq/shared/i18n";
import {
	CLAUDE_USAGE_URL,
	notedReset,
	noteLine,
	refillLine,
	resetLogins,
	usagePageTitle,
} from "@maxhq/shared/status/claude-reset";
import { resetCreditsLine } from "@maxhq/shared/status/reset-credits";
import { resetVisits } from "@maxhq/shared/status/reset-visit";
import type { Subscription } from "@maxhq/shared/status/subscriptions";
import type { ViewState } from "@maxhq/shared/view/replica";

import { useServices } from "../../services";
import { color, size } from "../../theme";

export const ClaudeResets = ({
	plan,
	view,
	now,
}: {
	plan: Subscription;
	view: ViewState;
	now: Timestamp;
}) => {
	const { t } = useI18n();
	const services = useServices();
	const [visits] = useState(() => resetVisits(services));
	const refills = useStore(visits.store, (s) => s.refills);
	useEffect(() => {
		const watch = AppState.addEventListener("change", (state) => {
			if (state === "active") visits.returned();
		});
		return () => watch.remove();
	}, [visits]);

	const logins = resetLogins(plan);
	if (logins.length === 0) return null;
	const noted = resetCreditsLine(plan.account) ? null : notedReset(view, logins, now);
	const line = noted ? noteLine(noted.note, now) : null;
	const refill = logins.map((login) => refills.get(login.id)).find(Boolean);
	const refilled = refillLine(view, refill, noted?.note.refilled_at ?? null, now);
	return (
		<>
			<View style={styles.row}>
				<Text style={[styles.note, line?.tone === "warn" && styles.soon]}>
					{line?.text ?? ""}
				</Text>
				<Pressable
					accessibilityRole="link"
					accessibilityHint={usagePageTitle(plan.account)}
					hitSlop={12}
					onPress={() => {
						visits.opened(logins.map((login) => login.id));
						Linking.openURL(CLAUDE_USAGE_URL).catch(() => {});
					}}
				>
					<Text style={styles.link}>{t("Use a reset…")}</Text>
				</Pressable>
			</View>
			{refilled ? (
				<Text accessibilityRole="alert" style={[styles.note, styles.refilled]}>
					{refilled}
				</Text>
			) : null}
		</>
	);
};

const styles = StyleSheet.create({
	row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
	note: { color: color.mutedForeground, fontSize: size.pill, flexShrink: 1 },
	soon: { color: color.busyText },
	refilled: { color: color.readyText },
	link: { color: color.primary, fontSize: size.meta },
});
