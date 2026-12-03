// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The usage calendar at the top of Settings: a square for each day of the
// last year, darker the more turns your agents started, with the month
// over each column and the weekday beside each row. Hovering a square says
// its day. The counts come from every connected device when Settings
// opens, and a device that can't count is named under the calendar.

import { memo, useEffect, useMemo, useState, type CSSProperties } from "react";

import { useServices, useView } from "@/app/services";
import { formatDate, t as translate, useI18n } from "@maxhq/shared/i18n";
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
	type UsageCalendar as Calendar,
	type UsageCount,
	usageDevices,
	weekStart,
	WEEKS,
} from "@maxhq/shared/settings/usage-calendar";

import { Section } from "./controls";

// Each level's shade: the theme's blue, mixed into the empty track.
const SHADES: Record<Level, string> = {
	0: "var(--track)",
	1: "color-mix(in oklab, var(--primary) 30%, var(--track))",
	2: "color-mix(in oklab, var(--primary) 55%, var(--track))",
	3: "color-mix(in oklab, var(--primary) 80%, var(--track))",
	4: "var(--primary)",
};

const LEVELS: readonly Level[] = [0, 1, 2, 3, 4];

// The rows that name their weekday, every other one as on a profile page.
const NAMED_ROWS = new Set([1, 3, 5]);

// A month's name may run over this many columns, which the next month's
// never needs, as months start at least four weeks apart.
const MONTH_SPAN = 3;

const QUIET = "text-[11.5px] text-muted-foreground";

const Square = ({ level, title, at }: { level: Level; title?: string; at?: CSSProperties }) => (
	<div
		role={title ? "img" : undefined}
		aria-label={title}
		title={title}
		className="aspect-square rounded-[2px]"
		style={{ ...at, background: SHADES[level] }}
	/>
);

// The squares, with the months over them and the weekdays beside them.
// It only draws again when the counts, the days or the language change.
const Grid = memo(function Grid({ calendar }: { calendar: Calendar; language: string }) {
	const format = dayFormat();
	const columns: CSSProperties = {
		gridTemplateColumns: `auto repeat(${WEEKS}, minmax(0, 1fr))`,
	};
	return (
		<div className="grid gap-[3px]" style={columns}>
			{calendar.months.map(({ week, date }) => (
				<span
					key={week}
					className="overflow-visible text-[10px] leading-3 whitespace-nowrap text-muted-foreground"
					style={{
						gridRow: 1,
						gridColumn: `${week + 2} / span ${Math.min(MONTH_SPAN, WEEKS - week)}`,
					}}
				>
					{formatDate(date, { month: "short" })}
				</span>
			))}
			{calendar.weekdays.map((date, row) => (
				<span
					key={row}
					className="pr-1 text-[10px] leading-none text-muted-foreground"
					style={{ gridRow: row + 2, gridColumn: 1, alignSelf: "center" }}
				>
					{NAMED_ROWS.has(row) ? formatDate(date, { weekday: "short" }) : ""}
				</span>
			))}
			{calendar.weeks.map((week, w) =>
				week.map((day, row) =>
					day ? (
						<Square
							key={`${w}-${row}`}
							level={day.level}
							title={dayText(day, format)}
							at={{ gridRow: row + 2, gridColumn: w + 2 }}
						/>
					) : null
				)
			)}
		</div>
	);
});

const Legend = () => (
	<div className="flex items-center gap-[3px]" aria-hidden>
		<span className={`${QUIET} mr-1`}>{translate("Less")}</span>
		{LEVELS.map((level) => (
			<div key={level} className="w-[11px]">
				<Square level={level} />
			</div>
		))}
		<span className={`${QUIET} ml-1`}>{translate("More")}</span>
	</div>
);

/** The usage calendar card, at the top of the Settings page. */
export const UsageCalendar = () => {
	const { language } = useI18n();
	const services = useServices();
	const now = useNow(5000);
	const firstDay = useMemo(() => weekStart(navigator.language), []);
	const today = new Date(now).setHours(0, 0, 0, 0);
	const days = useMemo(() => calendarDays(today, firstDay), [today, firstDay]);
	// Ask again only when a device joins, leaves, connects or drops.
	const deviceKey = useView((s) =>
		usageDevices(s.view, now)
			.map((d) => `${d.device}:${d.live}`)
			.join(" ")
	);

	const [count, setCount] = useState<UsageCount | null>(null);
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
	const left = count ? leftOutText(count.left) : "";
	return (
		<Section title={translate("Activity")}>
			<div className="flex flex-col gap-2 px-4 pt-1 pb-3">
				<Grid calendar={calendar} language={language} />
				<div className="flex justify-end">
					<Legend />
				</div>
				<p className="text-[12px] text-secondary-foreground">
					{count ? summaryText(calendar) : translate("Counting turns")}
				</p>
				{left ? <p className={QUIET}>{left}</p> : null}
			</div>
		</Section>
	);
};
