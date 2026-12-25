// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The usage calendar at the top of Settings, as on the desktop: a square
// for each day of the last year, darker the more turns your agents
// started. The weeks scroll sideways and open on the latest one, and a tap
// on a square says its day right over it, until you tap it again or scroll
// the weeks. The counts come from every connected device when Settings
// opens, and a device that can't count is named under it.

import { useCalendars, useLocales } from "expo-localization";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { PixelRatio, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { formatDate, useI18n } from "@maxhq/shared/i18n";
import { useNow } from "@maxhq/shared/lib/clock";
import {
	buildCalendar,
	calendarDays,
	dayBounds,
	dayFormat,
	dayText,
	keptUsage,
	leftOutText,
	type Level,
	summaryText,
	type UsageCalendar,
	type UsageCount,
	usageDevices,
	weekStart,
} from "@maxhq/shared/settings/usage-calendar";

import { useServices, useView } from "../../services";
import { color, radius, size, tint } from "../../theme";
import { Card } from "../../ui/Card";

// In whole pixels of the screen, so no square or gap is wider than the next.
const CELL = PixelRatio.roundToNearestPixel(12);
const GAP = PixelRatio.roundToNearestPixel(3);
const COLUMN = CELL + GAP;
const MONTHS = 16;
const ROWS = 7;
const ARROW = 8;
// How far a day's words may reach past the weeks at either end, still inside
// the card, so the arrow to the first or last week clears their corner.
const PAST = 8;

/** A tapped day: which one, and where its square's middle shows across the weeks. */
type Picked = { readonly index: number; readonly x: number };

// Each level's shade: the theme's blue over the card.
const SHADES: Record<Level, string> = {
	0: color.track,
	1: tint(color.primary, 0.3),
	2: tint(color.primary, 0.55),
	3: tint(color.primary, 0.8),
	4: color.primary,
};

const LEVELS: readonly Level[] = [0, 1, 2, 3, 4];

// The rows that name their weekday, every other one as on the desktop.
const NAMED_ROWS = new Set([1, 3, 5]);

/** The day weeks start on, from the phone's region, 0 for Sunday. */
const useWeekStart = (): number => {
	const calendar = useCalendars()[0];
	const locale = useLocales()[0];
	// The phone counts 1 for Sunday to 7 for Saturday.
	if (calendar.firstWeekday) return (calendar.firstWeekday - 1) % 7;
	return weekStart(locale.languageTag);
};

// The squares and the months over them, scrolled to the latest week. It
// only draws again when the counts, the days or the language change.
const Weeks = memo(function Weeks({
	calendar,
	onPick,
	onScroll,
}: {
	calendar: UsageCalendar;
	language: string;
	onPick: (picked: Picked) => void;
	onScroll: () => void;
}) {
	const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
	const scrolled = useRef(0);
	const format = dayFormat();
	return (
		<ScrollView
			ref={scroll}
			horizontal
			showsHorizontalScrollIndicator={false}
			onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}
			scrollEventThrottle={16}
			onScroll={(event) => {
				scrolled.current = event.nativeEvent.contentOffset.x;
			}}
			onScrollBeginDrag={onScroll}
		>
			<View>
				<View style={styles.months}>
					{calendar.months.map(({ week, date }) => (
						<Text
							key={week}
							style={[styles.label, styles.month, { left: week * COLUMN }]}
						>
							{formatDate(date, { month: "short" })}
						</Text>
					))}
				</View>
				<View style={styles.weeks}>
					{calendar.weeks.map((week, w) => (
						<View key={w} style={styles.week}>
							{week.map((day, row) =>
								day ? (
									<Pressable
										key={row}
										accessibilityRole="button"
										accessibilityLabel={dayText(day, format)}
										hitSlop={1}
										onPress={() =>
											onPick({
												index: w * ROWS + row,
												x: w * COLUMN + CELL / 2 - scrolled.current,
											})
										}
										style={[
											styles.cell,
											{ backgroundColor: SHADES[day.level] },
										]}
									/>
								) : (
									<View key={row} style={styles.cell} />
								)
							)}
						</View>
					))}
				</View>
			</View>
		</ScrollView>
	);
});

// What the tapped day says, in a small box right over its square with an
// arrow to it, and a ring around the square. The box stays inside the card.
const DayTip = ({ picked, text }: { picked: Picked; text: string }) => {
	const [room, setRoom] = useState(0);
	const [width, setWidth] = useState(0);
	const row = picked.index % ROWS;
	const left = Math.max(-PAST, Math.min(picked.x - width / 2, room + PAST - width));
	return (
		<View
			pointerEvents="none"
			style={StyleSheet.absoluteFill}
			onLayout={(event) => setRoom(event.nativeEvent.layout.width)}
		>
			<View
				style={[
					styles.ring,
					{ left: picked.x - CELL / 2 - 1, top: MONTHS + row * COLUMN - 1 },
				]}
			/>
			{/* Unseen until it's measured, so it never jumps into place. */}
			<View
				style={[
					styles.tip,
					{ left, bottom: (ROWS - row) * COLUMN + 6, opacity: width > 0 ? 1 : 0 },
				]}
				onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
			>
				<View style={[styles.arrow, { left: picked.x - left - ARROW / 2 }]} />
				<Text style={styles.tipText} accessibilityLiveRegion="polite">
					{text}
				</Text>
			</View>
		</View>
	);
};

/** The usage calendar card, first on the Settings screen. */
export const UsageCalendarCard = () => {
	const { t, language } = useI18n();
	const services = useServices();
	const now = useNow(10_000);
	const firstDay = useWeekStart();
	const today = new Date(now).setHours(0, 0, 0, 0);
	const days = useMemo(() => calendarDays(today, firstDay), [today, firstDay]);
	// Ask again only when a device joins, leaves, connects or drops.
	const deviceKey = useView((s) =>
		usageDevices(s.view, now)
			.map((d) => `${d.device}:${d.live}`)
			.join(" ")
	);

	const [count, setCount] = useState<UsageCount | null>(null);
	const [picked, setPicked] = useState<Picked | null>(null);
	const pick = useCallback(
		(next: Picked) => setPicked((now) => (now?.index === next.index ? null : next)),
		[]
	);
	const unpick = useCallback(() => setPicked(null), []);
	useEffect(() => {
		let gone = false;
		const devices = usageDevices(services.view.getState().view, Date.now());
		void keptUsage(services.source, devices, dayBounds(days), Date.now()).then((counted) => {
			if (!gone) setCount(counted);
		});
		return () => {
			gone = true;
		};
	}, [services, days, deviceKey]);

	const calendar = useMemo(() => buildCalendar(days, count?.days ?? []), [days, count]);
	// Read afresh, so a picked day says its count as it is after a new one came in.
	const day = picked ? calendar.days[picked.index] : undefined;
	const left = count ? leftOutText(count.left) : "";
	return (
		<Card title={t("Activity")}>
			<View style={styles.body}>
				<View style={styles.grid}>
					<View style={styles.weekdays}>
						{calendar.weekdays.map((date, row) => (
							<Text key={row} style={[styles.label, styles.weekday]}>
								{NAMED_ROWS.has(row) ? formatDate(date, { weekday: "short" }) : ""}
							</Text>
						))}
					</View>
					<View style={styles.strip}>
						<Weeks
							calendar={calendar}
							language={language}
							onPick={pick}
							onScroll={unpick}
						/>
						{picked && day ? (
							<DayTip key={picked.index} picked={picked} text={dayText(day)} />
						) : null}
					</View>
				</View>
				<View
					style={styles.legend}
					accessibilityElementsHidden
					importantForAccessibility="no-hide-descendants"
				>
					<Text style={styles.label}>{t("Less")}</Text>
					{LEVELS.map((level) => (
						<View
							key={level}
							style={[styles.cell, { backgroundColor: SHADES[level] }]}
						/>
					))}
					<Text style={styles.label}>{t("More")}</Text>
				</View>
				<Text style={styles.summary}>
					{count ? summaryText(calendar) : t("Counting turns")}
				</Text>
				{left ? <Text style={styles.note}>{left}</Text> : null}
			</View>
		</Card>
	);
};

const styles = StyleSheet.create({
	body: { gap: 8, paddingHorizontal: 14, paddingBottom: 14, paddingTop: 4 },
	grid: { flexDirection: "row", gap: 4 },
	weekdays: { paddingTop: MONTHS, gap: GAP },
	weekday: { height: CELL, lineHeight: CELL },
	months: { height: MONTHS },
	month: { position: "absolute", top: 0 },
	weeks: { flexDirection: "row", gap: GAP },
	week: { gap: GAP },
	cell: { width: CELL, height: CELL, borderRadius: 2 },
	label: { color: color.mutedForeground, fontSize: 10 },
	legend: { flexDirection: "row", alignItems: "center", alignSelf: "flex-end", gap: GAP },
	strip: { flex: 1 },
	ring: {
		position: "absolute",
		width: CELL + 2,
		height: CELL + 2,
		borderRadius: 3,
		borderWidth: 1,
		borderColor: tint(color.foreground, 0.7),
	},
	tip: {
		position: "absolute",
		maxWidth: "100%",
		paddingHorizontal: 8,
		paddingVertical: 5,
		borderRadius: radius.sm,
		backgroundColor: color.tip,
	},
	tipText: { color: color.tipForeground, fontSize: size.meta, textAlign: "center" },
	arrow: {
		position: "absolute",
		bottom: -ARROW / 2,
		width: ARROW,
		height: ARROW,
		transform: [{ rotate: "45deg" }],
		backgroundColor: color.tip,
	},
	summary: { color: color.secondaryForeground, fontSize: size.meta },
	note: { color: color.mutedForeground, fontSize: size.meta },
});
