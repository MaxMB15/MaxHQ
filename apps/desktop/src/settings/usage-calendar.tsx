// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The usage calendar at the top of Settings: a square for each day of the
// last year, darker the more turns your agents started, with the month
// over each column and the weekday beside each row. Pointing at a square, or
// going to it with the arrow keys, says its day. The counts come from every
// connected device when Settings opens, and a device that can't count is
// named under the calendar.

import {
	memo,
	useEffect,
	useMemo,
	useState,
	type CSSProperties,
	type FocusEvent,
	type KeyboardEvent,
} from "react";

import { useServices, useView } from "@/app/services";
import { MarkTooltip } from "@/components/ui/tooltip";
import { formatDate, t as translate, useI18n } from "@maxhq/shared/i18n";
import { useNow } from "@maxhq/shared/lib/clock";
import {
	buildCalendar,
	calendarDays,
	dayBounds,
	dayByKey,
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

// A length in whole pixels of the screen, so every square and gap is as wide
// as the next at any width and interface size. The hair on top keeps the
// engine, which cuts a length down to a 64th of a pixel, from ending up just
// under it, which 53 columns would add up to a pixel.
const wholePixels = (how: "nearest" | "down", length: string): string =>
	`calc(round(${how}, ${length}, var(--device-pixel, 1px)) + 0.002px)`;

// The width of the weekday names, the gap between squares, and the largest
// square that fits all the weeks. Everything is placed by these, so no label
// can stretch a row or a column.
const SIZES = {
	"--names": "24px",
	"--gap": wholePixels("nearest", "3px"),
	"--square": wholePixels("down", `(100cqw - var(--names)) / ${WEEKS} - var(--gap)`),
} as CSSProperties;

const QUIET = "text-[11.5px] text-muted-foreground";
const LABEL = "text-[10px] whitespace-nowrap text-muted-foreground";
const SQUARE = "size-(--square) shrink-0 rounded-[2px]";

// A day's square takes the pointer in half the gap around it too, so the
// tooltip goes from one to the next without a break between them.
const DAY = `${SQUARE} relative outline-foreground/70 before:absolute before:inset-[calc(var(--gap)/-2)] hover:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring`;

// Every day's square, a row for each weekday, with the months over them and
// the weekdays beside them. It only draws again when the counts, the days or
// the language change, or the keyboard goes to another day.
const Squares = memo(function Squares({
	calendar,
	stop,
}: {
	calendar: Calendar;
	language: string;
	/** The day Tab goes to. */
	stop: number;
}) {
	const format = dayFormat();
	return (
		<>
			<div aria-hidden className={`${LABEL} relative h-3 leading-3`}>
				{calendar.months.map(({ week, date }) => (
					<span
						key={week}
						className="absolute"
						style={{
							left: `calc(var(--names) + var(--gap) + ${week} * (var(--square) + var(--gap)))`,
						}}
					>
						{formatDate(date, { month: "short" })}
					</span>
				))}
			</div>
			{calendar.weekdays.map((weekday, row) => (
				<div key={row} role="row" className="flex h-(--square) gap-(--gap)">
					<span
						role="rowheader"
						aria-label={formatDate(weekday, { weekday: "long" })}
						className={`${LABEL} w-(--names) shrink-0 leading-(--square)`}
					>
						{NAMED_ROWS.has(row) ? formatDate(weekday, { weekday: "short" }) : null}
					</span>
					{calendar.weeks.map((week, w) => {
						const day = week[row];
						const index = w * week.length + row;
						return day ? (
							<div
								key={w}
								role="gridcell"
								aria-label={dayText(day, format)}
								data-day={index}
								tabIndex={index === stop ? 0 : -1}
								className={DAY}
								style={{ background: SHADES[day.level] }}
							/>
						) : null;
					})}
				</div>
			))}
		</>
	);
});

// The day's square an event is on, if it's on one.
const squareAt = (target: EventTarget): HTMLElement | null =>
	target instanceof Element ? target.closest<HTMLElement>("[data-day]") : null;

const dayOf = (square: HTMLElement): number => Number(square.dataset.day);

// The squares as one stop for Tab, with one tooltip for all of them. Pointing
// at another day only draws the tooltip again.
const Grid = ({ calendar, language }: { calendar: Calendar; language: string }) => {
	const { days } = calendar;
	const [shown, setShown] = useState<HTMLElement | null>(null);
	const [picked, setPicked] = useState<number | null>(null);
	const day = shown ? days[dayOf(shown)] : undefined;

	const onFocus = (e: FocusEvent) => {
		const square = squareAt(e.target);
		setShown(square);
		if (square) setPicked(dayOf(square));
	};
	const onKeyDown = (e: KeyboardEvent) => {
		const square = squareAt(e.target);
		if (!square || e.metaKey || e.ctrlKey || e.altKey) return;
		const to = dayByKey(e.key, dayOf(square), days.length);
		if (to === null) return;
		e.preventDefault();
		e.currentTarget.querySelector<HTMLElement>(`[data-day="${to}"]`)?.focus();
	};
	return (
		<>
			<div
				role="grid"
				aria-label={translate("Activity")}
				className="flex flex-col gap-(--gap)"
				onPointerOver={(e) => setShown(squareAt(e.target))}
				onPointerLeave={() => setShown(null)}
				onFocus={onFocus}
				onBlur={() => setShown(null)}
				onKeyDown={onKeyDown}
			>
				<Squares
					calendar={calendar}
					language={language}
					stop={Math.min(picked ?? days.length, days.length - 1)}
				/>
			</div>
			<MarkTooltip anchor={day ? shown : null}>{day ? dayText(day) : null}</MarkTooltip>
		</>
	);
};

const Legend = () => (
	<div className="flex items-center gap-(--gap) self-end" aria-hidden>
		<span className={`${QUIET} mr-1`}>{translate("Less")}</span>
		{LEVELS.map((level) => (
			<div key={level} className={SQUARE} style={{ background: SHADES[level] }} />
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
				<div className="@container">
					<div className="flex w-fit flex-col gap-2" style={SIZES}>
						<Grid calendar={calendar} language={language} />
						<Legend />
					</div>
				</div>
				<p className="text-[12px] text-secondary-foreground">
					{count ? summaryText(calendar) : translate("Counting turns")}
				</p>
				{left ? <p className={QUIET}>{left}</p> : null}
			</div>
		</Section>
	);
};
