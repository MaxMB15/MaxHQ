// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Plan usage, as the desktop's usage popover shows it: each Claude and
// Codex login with its windows, how much of each is used and when it
// resets, and Cursor's month once a Mac turns Cursor usage on. A Codex
// login says how many resets it has banked and when the next one expires,
// which opening the screen asks each device to list unless it did lately. A
// Claude login shows the resets you noted, and the way to Claude's own page
// for them. Below them, a cloud model server with credits, such as OpenRouter, shows
// what's left. Pulling the list down checks usage now.

import { useI18n } from "@maxhq/shared/i18n";

import { useEffect, useState } from "react";
import {
	ScrollView,
	StyleSheet,
	Text,
	type TextStyle,
	useWindowDimensions,
	View,
} from "react-native";

import type { Timestamp } from "@maxhq/shared/bindings";
import { useNow } from "@maxhq/shared/lib/clock";
import { type CreditsView, serverCreditRows } from "@maxhq/shared/local-models/credits";
import { formatAgo, formatPercent } from "@maxhq/shared/status/format";
import { resetCreditsLine, resetExpiryLine } from "@maxhq/shared/status/reset-credits";
import {
	accountName,
	accountWindows,
	atLimit,
	blockingWindow,
	cycleWindows,
	type WindowView,
} from "@maxhq/shared/status/usage";
import type { Subscription } from "@maxhq/shared/status/subscriptions";
import {
	accountStatus,
	planNote,
	resetText,
	usageCheckFailure,
	usagePlans,
	weekNote,
} from "@maxhq/shared/status/usage-text";
import type { ViewState } from "@maxhq/shared/view/replica";
import { newestUsageCheck } from "@maxhq/shared/view/select";

import type { ScreenProps } from "../../navigation";
import { useServices, useView } from "../../services";
import { color, size, tint } from "../../theme";
import { Card } from "../../ui/Card";
import { ConnectionBanner } from "../../ui/ConnectionBanner";
import { Header } from "../../ui/Header";
import { usePullToRefresh } from "../../ui/Refresh";
import { Bar } from "./Bar";
import { ClaudeResets } from "./ClaudeResets";

export const UsageScreen = ({ navigation }: ScreenProps<"Usage">) => {
	const { t } = useI18n();

	const { source } = useServices();
	const view = useView((s) => s.view);
	const now = useNow(10_000);
	const list = usagePlans(view);
	const credited = serverCreditRows(view, now);
	const checked = newestUsageCheck(view);
	const [failure, setFailure] = useState<string | null>(null);
	useEffect(() => {
		void source.usageOpened();
	}, [source]);
	const refreshControl = usePullToRefresh(() => {
		setFailure(null);
		return source.refreshUsage(null).then(
			(result) => setFailure(usageCheckFailure(result)),
			() => setFailure(t("Couldn't check usage."))
		);
	});
	return (
		<View style={styles.screen}>
			<Header
				title={t("Usage")}
				back={{ label: t("Back"), onPress: () => navigation.goBack() }}
			/>
			<ConnectionBanner />
			<ScrollView contentContainerStyle={styles.content} refreshControl={refreshControl}>
				<Text style={styles.summary}>
					{checked !== undefined
						? t("Updated {{time}}. Pull down to check now.", {
								time: formatAgo(checked, now),
							})
						: t("Not checked yet. Pull down to check now.")}
				</Text>
				{failure ? (
					<Text accessibilityRole="alert" style={styles.failure}>
						{failure}
					</Text>
				) : null}
				{list.length === 0 ? (
					<Text style={styles.summary}>
						{t("No Claude or Codex login found on your devices yet.")}
					</Text>
				) : null}
				{list.length > 0 || credited.length > 0 ? (
					<Card label={t("Plan usage")}>
						{list.map((plan, i) => (
							<AccountSection
								key={plan.account.id}
								plan={plan}
								view={view}
								now={now}
								first={i === 0}
							/>
						))}
						{credited.map(({ server, view: credits }, i) => (
							<CreditsSection
								key={server.id}
								name={server.label}
								credits={credits}
								first={list.length === 0 && i === 0}
							/>
						))}
					</Card>
				) : null}
			</ScrollView>
		</View>
	);
};

const AccountSection = ({
	plan,
	view,
	now,
	first,
}: {
	plan: Subscription;
	view: ViewState;
	now: Timestamp;
	first: boolean;
}) => {
	const { account } = plan;
	const windows = [...accountWindows(account), ...cycleWindows(account)];
	const limited = atLimit(account);
	const blocking = blockingWindow(account)?.label;
	const failureNote = planNote(view, plan, now);
	const note = weekNote(windows, now);
	// Only the desktop app spends a reset, so the phone shows the count alone.
	const banked = resetCreditsLine(account);
	const expiry = banked ? resetExpiryLine(account, now) : undefined;
	return (
		<View style={[styles.account, !first && styles.line, limited && styles.limited]}>
			<View style={styles.head}>
				<Text style={styles.name} numberOfLines={1}>
					{accountName(account)}
				</Text>
				<Text style={[styles.status, limited && styles.busyText]} numberOfLines={1}>
					{accountStatus(view, plan)}
				</Text>
			</View>
			{windows.map((w) => (
				<WindowRow key={w.label} window={w} now={now} blocking={blocking === w.label} />
			))}
			{note ? <Text style={[styles.note, styles.busyText]}>{note}</Text> : null}
			{banked ? <Text style={styles.note}>{banked}</Text> : null}
			{expiry ? (
				<Text style={[styles.note, expiry.tone === "warn" && styles.busyText]}>
					{expiry.text}
				</Text>
			) : null}
			{account.vendor === "claude" ? (
				<ClaudeResets plan={plan} view={view} now={now} />
			) : null}
			{failureNote ? <Text style={styles.note}>{failureNote}</Text> : null}
		</View>
	);
};

/**
 * A cloud model server's credits, named after the server. After a failed
 * read the last figures show dimmed, with why under them.
 */
const CreditsSection = ({
	name,
	credits,
	first,
}: {
	name: string;
	credits: CreditsView;
	first: boolean;
}) => {
	useI18n();
	return (
		<View style={[styles.account, !first && styles.line]}>
			<View style={[styles.credits, credits.stale && styles.stale]}>
				<View style={styles.head}>
					<Text style={styles.name} numberOfLines={1}>
						{name}
					</Text>
					<Text style={styles.status} numberOfLines={1}>
						{credits.status}
					</Text>
				</View>
				{credits.bars.map(({ window: w, text }) => (
					<Meter
						key={w.label}
						window={w}
						text={text}
						spoken={[w.label, text].join(", ")}
					/>
				))}
			</View>
			{credits.stale ? <Text style={styles.note}>{credits.title}</Text> : null}
		</View>
	);
};

/**
 * A window: its name and what's said about it, then its bar and how much is
 * used. The words go on a line of their own when they don't fit beside the
 * name, as with large text.
 */
const Meter = ({
	window,
	text,
	textStyle,
	spoken,
}: {
	window: Pick<WindowView, "label" | "percent" | "usedUp">;
	text: string;
	textStyle?: TextStyle | false;
	/** What VoiceOver reads for it. */
	spoken: string;
}) => {
	const { fontScale } = useWindowDimensions();
	return (
		<View style={styles.window} accessible accessibilityLabel={spoken}>
			<View style={styles.words}>
				<Text style={styles.windowLabel}>{window.label}</Text>
				<Text style={[styles.reset, textStyle]}>{text}</Text>
			</View>
			{window.percent === null ? null : (
				<View style={styles.gauge}>
					<Bar percent={window.percent} full={window.usedUp} style={styles.bar} />
					<Text
						numberOfLines={1}
						// Room for "100 %", so the bars end at one line.
						style={[
							styles.percent,
							{ minWidth: 36 * fontScale },
							window.usedUp && styles.usedUp,
						]}
					>
						{formatPercent(window.percent)}
					</Text>
				</View>
			)}
		</View>
	);
};

const WindowRow = ({
	window,
	now,
	blocking,
}: {
	window: WindowView;
	now: Timestamp;
	blocking: boolean;
}) => {
	const { t } = useI18n();

	const percent = window.percent === null ? "" : formatPercent(window.percent);
	const reset = resetText(window, now);
	return (
		<Meter
			window={window}
			text={reset}
			textStyle={blocking && styles.busyText}
			spoken={[window.label, percent && t("{{percent}} used", { percent }), reset]
				.filter(Boolean)
				.join(", ")}
		/>
	);
};

const styles = StyleSheet.create({
	screen: { flex: 1, backgroundColor: color.background },
	content: { padding: 14, gap: 12 },
	summary: { color: color.mutedForeground, fontSize: size.meta, paddingHorizontal: 2 },
	failure: { color: color.errorText, fontSize: size.meta, paddingHorizontal: 2 },
	account: { paddingHorizontal: 14, paddingVertical: 12, gap: 8 },
	line: { borderTopColor: color.border, borderTopWidth: StyleSheet.hairlineWidth },
	limited: { backgroundColor: tint(color.busy, 0.05) },
	head: {
		flexDirection: "row",
		flexWrap: "wrap",
		alignItems: "baseline",
		justifyContent: "space-between",
		columnGap: 8,
	},
	name: { maxWidth: "100%", color: color.foreground, fontSize: size.small, fontWeight: "600" },
	status: { color: color.mutedForeground, fontSize: size.tiny },
	busyText: { color: color.busyText },
	window: { gap: 4 },
	words: {
		flexDirection: "row",
		flexWrap: "wrap",
		justifyContent: "space-between",
		columnGap: 8,
	},
	gauge: { flexDirection: "row", alignItems: "center", gap: 8 },
	windowLabel: { color: color.secondaryForeground, fontSize: size.tiny },
	bar: { flex: 1, height: 5, borderRadius: 3 },
	percent: {
		textAlign: "right",
		color: color.secondaryForeground,
		fontSize: size.tiny,
		fontVariant: ["tabular-nums"],
	},
	usedUp: { color: color.busy },
	reset: { color: color.mutedForeground, fontSize: size.tiny },
	note: { color: color.mutedForeground, fontSize: size.pill },
	credits: { gap: 8 },
	stale: { opacity: 0.55 },
});
