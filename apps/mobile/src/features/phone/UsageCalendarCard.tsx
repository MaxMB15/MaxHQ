// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The usage calendar at the top of Settings, as on the desktop: a square
// for each day of the last year, darker the more turns your agents
// started. The weeks scroll sideways and open on the latest one, and a tap
// on a square says its day. The counts come from every connected device
// when Settings opens, and a device that can't count is named under it.

import { useCalendars, useLocales } from "expo-localization";
import { memo, useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { formatDate, useI18n } from "@maxhq/shared/i18n";
import { useNow } from "@maxhq/shared/lib/clock";
import {
	buildCalendar,
	type CalendarDay,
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
import { color, size, tint } from "../../theme";
import { Card } from "../../ui/Card";

const CELL = 12;
const GAP = 3;
const COLUMN = CELL + GAP;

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
}: {
	calendar: UsageCalendar;
	language: string;
	onPick: (day: CalendarDay) => void;
}) {
	const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
	const format = dayFormat();
	return (
		<ScrollView
			ref={scroll}
			horizontal
			showsHorizontalScrollIndicator={false}
			onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}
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
										onPress={() => onPick(day)}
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
	const [picked, setPicked] = useState<CalendarDay | null>(null);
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
	// A picked day shows its count as it is now, after a new count came in.
	const shown = picked
		? calendar.weeks.flat().find((day) => day?.date.getTime() === picked.date.getTime())
		: undefined;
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
					<Weeks calendar={calendar} language={language} onPick={setPicked} />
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
				{shown ? (
					<Text style={styles.picked} accessibilityLiveRegion="polite">
						{dayText(shown)}
					</Text>
				) : null}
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
	weekdays: { paddingTop: 16, gap: GAP },
	weekday: { height: CELL, lineHeight: CELL },
	months: { height: 16 },
	month: { position: "absolute", top: 0 },
	weeks: { flexDirection: "row", gap: GAP },
	week: { gap: GAP },
	cell: { width: CELL, height: CELL, borderRadius: 2 },
	label: { color: color.mutedForeground, fontSize: 10 },
	legend: { flexDirection: "row", alignItems: "center", alignSelf: "flex-end", gap: GAP },
	picked: { color: color.foreground, fontSize: size.meta },
	summary: { color: color.secondaryForeground, fontSize: size.meta },
	note: { color: color.mutedForeground, fontSize: size.meta },
});
