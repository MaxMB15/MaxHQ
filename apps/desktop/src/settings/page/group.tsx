// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The group that shows: its heading and its cards, each with where it
// applies. Only this one renders, so opening Settings costs what you see.
// It scrolls to the card or the row a link or a search asks for, and
// otherwise comes back where you left it.

import { type CSSProperties, Fragment, memo, useLayoutEffect, useRef } from "react";

import { useServices } from "@/app/services";
import { flash } from "@/lib/flash";
import { groupOf, type SettingsGroup } from "@maxhq/shared/guide/settings-link";
import { t as translate, useI18n } from "@maxhq/shared/i18n";

import { CardScope } from "../controls";
import { AppNoSandboxNote } from "../no-sandbox-note";
import { keepScroll, pageCardId, revealed, scrollOf, useSettings } from "../store";
import { UsageCalendar } from "../usage-calendar";
import { GROUPS, PAGE, SCOPE_LABEL, showsHere } from "./cards";
import { DevicesGroup } from "./devices";
import { Subheading } from "./subheading";

// Whether scrolls glide, which they don't when you asked for less motion.
const glides = (): boolean =>
	typeof window.matchMedia !== "function" ||
	!window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The room kept over what a link or a search leads to, in pixels. */
const ROOM = 12;

/** The room over a row, for the heading of its card and a line before it. */
const ROW_ROOM = 48;

// The row in `card` for the setting a search found, by its name.
const rowFor = (card: Element, setting: string | null): HTMLElement | null =>
	setting === null
		? null
		: ([...card.querySelectorAll<HTMLElement>("[data-setting]")].find(
				(row) => row.dataset.setting === setting
			) ?? null);

// Scrolls `box` to `card`, or to the row for `setting` in it, which lights
// up. What stays at the top as the box scrolls never covers it.
const scrollTo = (box: HTMLElement, card: HTMLElement, setting: string | null, glide: boolean) => {
	const row = rowFor(card, setting);
	const stays = box.querySelector<HTMLElement>("[data-stays]")?.offsetHeight ?? 0;
	const top =
		(row ?? card).getBoundingClientRect().top -
		box.getBoundingClientRect().top +
		box.scrollTop -
		stays -
		(row ? ROW_ROOM : ROOM);
	if (glide && typeof box.scrollTo === "function") box.scrollTo({ top, behavior: "smooth" });
	else box.scrollTop = top;
	if (row) flash(row);
};

// A group's cards, each under the small heading it sits under, if any.
const GroupCards = ({ group }: { group: SettingsGroup }) => {
	useI18n();
	const cards = PAGE.filter((entry) => groupOf(entry.card) === group && showsHere(entry));
	return cards.map(({ card, under, scope, Body }, at) => (
		<Fragment key={card}>
			{under && under !== cards[at - 1]?.under ? (
				<Subheading title={translate(under)} />
			) : null}
			<div id={pageCardId(card)}>
				<CardScope.Provider value={translate(SCOPE_LABEL[scope])}>
					<Body />
				</CardScope.Provider>
			</div>
		</Fragment>
	));
};

/** The group you're in. */
export const Group = memo(function Group() {
	useI18n();
	const services = useServices();
	const group = useSettings((s) => s.group);
	const tab = useSettings((s) => s.tab);
	const reveal = useSettings((s) => s.reveal);
	const setting = useSettings((s) => s.setting);
	const box = useRef<HTMLDivElement>(null);
	// What the box last showed, since only a jump within it glides.
	const showing = group === "devices" ? tab : group;
	const last = useRef<string | null>(null);

	useLayoutEffect(() => {
		const scroller = box.current;
		if (!scroller) return;
		const same = last.current === showing;
		last.current = showing;
		if (reveal === null) {
			if (!same) scroller.scrollTop = scrollOf(services);
			return;
		}
		const card = document.getElementById(reveal);
		if (card && scroller.contains(card)) scrollTo(scroller, card, setting, same && glides());
		revealed(services);
	}, [showing, reveal, setting, services]);

	const { label, hint } = GROUPS.find((entry) => entry.group === group)!;
	return (
		<div
			ref={box}
			onScroll={(e) => keepScroll(services, e.currentTarget.scrollTop)}
			className="min-w-0 flex-1 overflow-y-auto bg-background px-8 pb-10"
			style={{ "--dot-surface": "var(--card)" } as CSSProperties}
		>
			<div className="flex max-w-[700px] flex-col gap-3 pt-5">
				<div className="flex flex-wrap items-baseline gap-x-2.5 pr-8">
					<h2 className="text-[16px] font-[600] text-foreground-strong">
						{translate(label)}
					</h2>
					<p className="text-[12px] text-muted-foreground">{translate(hint)}</p>
				</div>
				{group === "general" ? <UsageCalendar /> : null}
				{group === "permissions" ? <AppNoSandboxNote /> : null}
				{group === "devices" ? <DevicesGroup /> : <GroupCards group={group} />}
			</div>
		</div>
	);
});
