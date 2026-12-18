// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The files' part of the "Edit from here" dialog. A tick puts back the files
// only the agent's turns changed, and under it a few lines say what happens
// to the rest. "Show files" opens the lists: those that go back, those that
// stay because someone else may have changed them, each with why, and those
// MaxHQ never saved, which can't be ticked. Each file can be ticked on its
// own. Then the answer, when some files stayed: which, and why.

import { ChevronDown } from "lucide-react";
import { useId, useState } from "react";

import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import { FileLine } from "@/pulls/file-line";
import {
	type FileLists,
	type FileRow,
	type FileSection,
	FILES_WORDS,
	fileSections,
	filesSummary,
	hasAllTick,
	type MoreRow,
	putBackLabel,
	toldWords,
	type useFileTicks,
} from "@maxhq/shared/agent-view/rewind-files";
import type { RewoundNews } from "@maxhq/shared/agent-view/rewind";
import { useI18n } from "@maxhq/shared/i18n";

/** The ticks of a plan's lists and what changes them. */
export type Ticks = ReturnType<typeof useFileTicks>;

const TEXT = "text-[12.5px] leading-[1.5] text-secondary-foreground";
const WHY = "pl-6 text-[11.5px] leading-[1.4] text-muted-foreground";
// The room a tick takes, for a row that has none to line up with those that do.
const NO_TICK = <span aria-hidden className="size-4 shrink-0" />;

const Row = ({ row, ticks, off }: { row: FileRow; ticks: Ticks; off: boolean }) => {
	const { id } = row;
	return (
		<li className="flex flex-col gap-0.5 py-[3px]">
			<div className="flex min-h-5 items-center gap-2 text-[12px]">
				{id === null ? (
					NO_TICK
				) : (
					<Checkbox
						aria-label={FILES_WORDS.tick(row.path)}
						checked={row.ticked}
						disabled={off}
						onCheckedChange={(on) => ticks.one(id, on)}
					/>
				)}
				<FileLine status={row.change ?? ""} path={row.path} />
			</div>
			{row.why ? <p className={WHY}>{row.why}</p> : null}
		</li>
	);
};

const More = ({ more, ticks, off }: { more: MoreRow; ticks: Ticks; off: boolean }) => (
	<li className="flex min-h-5 items-center gap-2 py-[3px] text-[12px] text-muted-foreground">
		{more.tick === null ? (
			NO_TICK
		) : (
			<Checkbox
				aria-label={FILES_WORDS.rest(more.count)}
				checked={more.tick}
				disabled={off}
				onCheckedChange={(on) => ticks.rest(on)}
			/>
		)}
		{more.text}
	</li>
);

const Section = ({ section, ticks, off }: { section: FileSection; ticks: Ticks; off: boolean }) => {
	const id = useId();
	return (
		<section aria-labelledby={id} className="flex flex-col gap-0.5">
			<h4 id={id} className="text-[11.5px] font-[600] text-secondary-foreground">
				{section.title}
			</h4>
			<ul className="flex flex-col">
				{section.rows.map((row, i) => (
					// Two names that aren't Unicode can look the same, so the place tells them apart.
					<Row key={`${row.id ?? "unsaved"} ${i}`} row={row} ticks={ticks} off={off} />
				))}
				{section.more ? <More more={section.more} ticks={ticks} off={off} /> : null}
			</ul>
		</section>
	);
};

/**
 * The tick for the files, what happens to each kind, and the lists. The
 * lists start open when only files that may hold someone else's work
 * changed, since ticking one of those is all there is to do. `off` holds
 * the ticks still while the agent goes back with them.
 */
export const RewindFilesPart = ({
	lists,
	ticks,
	off,
}: {
	lists: FileLists;
	ticks: Ticks;
	off: boolean;
}) => {
	useI18n();
	const id = useId();
	const all = hasAllTick(lists, ticks.ticks);
	const [open, setOpen] = useState(() => !all);
	const label = putBackLabel(lists, ticks.ticks);
	return (
		<section className="flex flex-col gap-2 rounded-lg border border-border bg-subpanel px-3 py-2.5">
			{all ? (
				<label className="inline-flex items-center gap-2 text-[12.5px] font-[600] text-foreground tabular-nums">
					<Checkbox
						aria-label={label}
						checked={ticks.count > 0}
						disabled={off}
						onCheckedChange={() => ticks.all()}
					/>
					{label}
				</label>
			) : null}
			{filesSummary(lists, ticks.ticks).map((line) => (
				<p key={line} className={TEXT}>
					{line}
				</p>
			))}
			<button
				type="button"
				aria-expanded={open}
				aria-controls={open ? id : undefined}
				onClick={() => setOpen(!open)}
				className="inline-flex h-6 items-center gap-1 self-start rounded-[6px] border border-input bg-card px-2 text-[12px] text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
			>
				{open ? FILES_WORDS.hide : FILES_WORDS.show}
				<ChevronDown
					aria-hidden
					size={11}
					strokeWidth={2.2}
					className={cn(
						"text-muted-foreground transition-transform motion-reduce:transition-none",
						open && "rotate-180"
					)}
				/>
			</button>
			{open ? (
				<div
					id={id}
					className="flex max-h-[264px] flex-col gap-2.5 overflow-y-auto pr-1 select-text"
				>
					{fileSections(lists, ticks.ticks).map((section) => (
						<Section key={section.key} section={section} ticks={ticks} off={off} />
					))}
				</div>
			) : null}
		</section>
	);
};

/** The files that stayed when some were to go back or come back, each with why. */
export const RewoundList = ({ news }: { news: RewoundNews }) => {
	useI18n();
	const id = useId();
	const words = toldWords(news.how, news.files);
	if (!words.heading) return null;
	return (
		<section
			aria-labelledby={id}
			className="flex flex-col gap-1.5 rounded-lg border border-border bg-subpanel px-3 py-2.5"
		>
			<h3 id={id} className="text-[12px] font-[600] text-foreground">
				{words.heading}
			</h3>
			<ul className="flex max-h-[264px] flex-col gap-1 overflow-y-auto select-text">
				{words.rows.map(({ path, why }, i) => (
					<li key={`${path} ${i}`} className="flex flex-col">
						<span className="font-mono text-[11.5px] break-all text-foreground">
							{path}
						</span>
						<span className="text-[11.5px] text-muted-foreground">{why}</span>
					</li>
				))}
				{words.more ? (
					<li className="text-[11.5px] text-muted-foreground">{words.more}</li>
				) : null}
			</ul>
		</section>
	);
};
