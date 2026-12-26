// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The left column of Settings: a search field, the groups with the one that
// shows marked, then the views of their own. While the field has words, it
// lists what matched under each group. Enter opens the first, and the
// arrow keys go through the rest.

import { Fragment, type KeyboardEvent, type RefObject } from "react";

import { DialogTitle } from "@/components/ui/dialog";
import { type Services, useServices } from "@/app/services";
import { Marked } from "@/components/marked";
import { Button } from "@/components/ui/button";
import { keyHint, SHORTCUTS } from "@/layout/shortcuts";
import { cn } from "@/lib/utils";
import { onMac } from "@/native/platform";
import { togglePalette } from "@/palette/store";
import type { SettingsGroup } from "@maxhq/shared/guide/settings-link";
import { t as translate, useI18n } from "@maxhq/shared/i18n";

import { FIELD } from "../controls";
import { closeSettings, LISTED_IN, showPlace, useSettings } from "../store";
import { GROUPS, ownViews } from "./cards";
import type { Hit, Results } from "./find";

const NAV_ITEM =
	"flex w-full min-w-0 items-center rounded-[7px] px-2.5 text-left text-[12.5px] text-secondary-foreground hover:bg-secondary hover:text-foreground aria-[current]:bg-selected aria-[current]:text-foreground-strong aria-[current]:hover:bg-selected";

// Where every name starts, past the room for the mark of the group that shows.
const START = "pl-[22px]";

const GroupButton = ({ group, label }: { group: SettingsGroup; label: string }) => {
	const services = useServices();
	// A login or a project is still in the group that lists it.
	const on = useSettings(
		(s) => s.group === group && (s.detail === null || LISTED_IN[s.detail.kind] === group)
	);
	return (
		<button
			type="button"
			aria-current={on ? "page" : undefined}
			onClick={() => showPlace(services, { kind: "page", at: group })}
			className={cn(NAV_ITEM, "min-h-[30px] gap-[9px]")}
		>
			<span
				aria-hidden
				className={cn("h-[14px] w-[3px] shrink-0 rounded-[2px]", on && "bg-primary")}
			/>
			{/* A long name, such as the German one of Actions and approvals, wraps. */}
			<span className="min-w-0 py-1">{label}</span>
		</button>
	);
};

const follow = (services: Services, hit: Hit): void =>
	showPlace(services, hit.place, hit.found.label);

const HitItem = ({ hit }: { hit: Hit }) => {
	const services = useServices();
	const { title, term } = hit.found;
	return (
		<button
			type="button"
			data-hit
			onClick={() => follow(services, hit)}
			className={cn(
				"flex min-h-[28px] w-full min-w-0 flex-col justify-center rounded-[7px] py-1 pr-2.5 text-left text-[12px] text-secondary-foreground hover:bg-secondary",
				START
			)}
		>
			<span className="truncate">
				<Marked spans={title} />
			</span>
			{term || hit.on ? (
				<span className="truncate text-[11px] text-muted-foreground">
					{term ? <Marked spans={term} /> : null}
					{term && hit.on ? " · " : null}
					{hit.on}
				</span>
			) : null}
		</button>
	);
};

// Moves the focus from the field through the hits and back, and gives
// whether it did.
const step = (e: KeyboardEvent<HTMLElement>): boolean => {
	const by = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
	if (by === 0) return false;
	const stops = [
		...e.currentTarget.querySelectorAll<HTMLElement>("input[type=search], [data-hit]"),
	];
	const next = stops[stops.indexOf(document.activeElement as HTMLElement) + by];
	if (stops.length < 2 || !next) return false;
	next.focus();
	return true;
};

const ViewsLabel = () => (
	<span
		className={cn(
			"mt-4 mb-1 pr-2.5 text-[11px] font-[600] tracking-[0.04em] text-muted-foreground uppercase",
			START
		)}
	>
		{translate("More")}
	</span>
);

// The views of their own, which show in place of the group with Back, and
// the keyboard shortcuts, which show over any view.
const OwnViewLinks = () => {
	const services = useServices();
	const detail = useSettings((s) => s.detail);
	return (
		<div role="group" aria-label={translate("More")} className="flex flex-col">
			<ViewsLabel />
			{ownViews().map(({ kind, title }) => (
				<button
					key={kind}
					type="button"
					aria-current={detail?.kind === kind ? "page" : undefined}
					aria-keyshortcuts={
						kind === "shortcuts" ? (onMac() ? "Meta+/" : "Control+/") : undefined
					}
					onClick={() => showPlace(services, { kind })}
					className={cn(NAV_ITEM, START, "min-h-[28px] gap-2")}
				>
					<span className="min-w-0 flex-1 truncate">{title}</span>
					{kind === "shortcuts" ? (
						<kbd className="rounded-[4px] border border-input px-[5px] font-mono text-[11px] text-secondary-foreground">
							{keyHint(SHORTCUTS.shortcuts)}
						</kbd>
					) : null}
				</button>
			))}
		</div>
	);
};

const NoHits = () => {
	const services = useServices();
	return (
		<div className="flex flex-col items-start gap-2 px-2.5">
			<p role="status" className="text-xs text-muted-foreground">
				{translate("No settings match")}
			</p>
			<Button
				onClick={() => {
					closeSettings(services);
					togglePalette(services);
				}}
			>
				{translate("Search everything")}
				<kbd className="font-mono text-[11px] text-muted-foreground">
					{keyHint(SHORTCUTS.palette)}
				</kbd>
			</Button>
		</div>
	);
};

/** The left column. */
export const Nav = ({
	results,
	field,
	query,
	onQuery,
}: {
	/** What the search found, or null while there's none. */
	results: Results | null;
	field: RefObject<HTMLInputElement | null>;
	query: string;
	onQuery: (query: string) => void;
}) => {
	useI18n();
	const services = useServices();
	const hitsIn = (group: Hit["group"]) =>
		results?.hits
			.filter((hit) => hit.group === group)
			.map((hit) => <HitItem key={hit.key} hit={hit} />);
	return (
		<nav
			aria-label={translate("Settings")}
			onKeyDown={(e) => {
				if (results && step(e)) e.preventDefault();
			}}
			// Its rows have a least height, and would shrink to that and cut off
			// their second line before the column scrolls.
			className="flex w-[228px] shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-sidebar-border bg-subpanel px-2.5 py-3.5 *:shrink-0"
		>
			<div className="sr-only">
				<DialogTitle>{translate("Settings")}</DialogTitle>
			</div>
			<input
				ref={field}
				type="search"
				aria-label={translate("Search settings")}
				aria-keyshortcuts={onMac() ? "Meta+F" : "Control+F"}
				placeholder={translate("Search settings")}
				spellCheck={false}
				autoComplete="off"
				value={query}
				onChange={(e) => onQuery(e.target.value)}
				onKeyDown={(e) => {
					// Esc clears the search first, and leaves it to the window once it's empty.
					if (e.key === "Escape" && query !== "") {
						e.preventDefault();
						e.stopPropagation();
						onQuery("");
					}
					const first = results?.hits[0];
					if (e.key === "Enter" && first) {
						e.preventDefault();
						follow(services, first);
					}
				}}
				className={cn(FIELD, "mb-2 h-[28px] w-full shrink-0")}
			/>
			{GROUPS.filter(({ group }) => !results || results.groups.has(group)).map(
				({ group, label }) => (
					<Fragment key={group}>
						<GroupButton group={group} label={translate(label)} />
						{hitsIn(group)}
					</Fragment>
				)
			)}
			{results ? null : <OwnViewLinks />}
			{results?.groups.has("views") ? (
				<div role="group" aria-label={translate("More")} className="flex flex-col">
					<ViewsLabel />
					{hitsIn("views")}
				</div>
			) : null}
			{results?.groups.size === 0 ? <NoHits /> : null}
		</nav>
	);
};
