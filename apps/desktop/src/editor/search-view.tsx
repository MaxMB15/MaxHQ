// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Search in the checkout's files. What it finds comes in as it's found, by
// file, with each match marked. The question stays while you look at another
// view of the column, and so does what it found.

import {
	CaseSensitive,
	ChevronRight,
	Ellipsis,
	type LucideIcon,
	Regex,
	WholeWord,
} from "lucide-react";
import { useCallback, useMemo, useRef } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import { useServices } from "@/app/services";
import { useFieldTyping } from "@/composer/typing-prefs";
import { panesOf } from "@/layout/panes";
import { cn } from "@/lib/utils";
import type { FilesAt, FoundFile, FoundLine, TextQuery } from "@maxhq/shared/bindings";
import type { Found } from "@maxhq/shared/editor/files";
import { folderOf } from "@maxhq/shared/editor/paths";
import type { EditorSession } from "@maxhq/shared/editor/session";
import { nameOf } from "@maxhq/shared/folders/path";
import { useI18n } from "@maxhq/shared/i18n";

import { useAsked } from "./column-store";
import { FileIcon } from "./file-icon";
import { openAt } from "./open";
import { codeOf } from "./open-editors";
import { RowList, type RowListHandle } from "./row-list";
import { ViewTitle } from "./view-title";

/** How long you stop typing before it looks. */
const PAUSE_MS = 200;

type Asked = Pick<TextQuery, "text" | "regex" | "case" | "word"> & {
	readonly include: string;
	readonly exclude: string;
	/** Whether the two fields for files show. */
	readonly more: boolean;
	readonly found: Found | null;
	readonly folded: ReadonlySet<string>;
};

type Search = {
	readonly store: StoreApi<Asked>;
	readonly ask: (change: Partial<Asked>) => void;
	/** Looks now instead of in a moment. */
	readonly now: () => void;
};

/** Patterns as you type them, with commas between. */
export const patternsOf = (text: string): string[] =>
	text
		.split(",")
		.map((one) => one.trim().replace(/^\.\//, ""))
		.filter((one) => one !== "");

const createSearch = (session: EditorSession): Search => {
	const store = createStore<Asked>(() => ({
		text: "",
		regex: false,
		case: false,
		word: false,
		include: "",
		exclude: "",
		more: false,
		found: null,
		folded: new Set(),
	}));
	let stop: (() => void) | null = null;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const now = () => {
		clearTimeout(timer);
		stop?.();
		stop = null;
		const { text, regex, case: exact, word, include, exclude } = store.getState();
		if (text === "") return store.setState({ found: null });
		// What it found before stays until the first of the new comes in.
		let first = true;
		stop = session.files.search(
			{
				text,
				regex,
				case: exact,
				word,
				include: patternsOf(include),
				exclude: patternsOf(exclude),
				ignored: false,
			},
			(found) => {
				store.setState(first ? { found, folded: new Set() } : { found });
				first = false;
			}
		);
	};
	return {
		store,
		now,
		ask: (change) => {
			store.setState(change);
			clearTimeout(timer);
			timer = setTimeout(now, PAUSE_MS);
		},
	};
};

// One for each checkout that's open, gone with its session.
const searches = new WeakMap<EditorSession, Search>();
const searchIn = (session: EditorSession): Search => {
	let search = searches.get(session);
	if (!search) searches.set(session, (search = createSearch(session)));
	return search;
};

type FoundRow =
	| { readonly kind: "file"; readonly file: FoundFile; readonly folded: boolean }
	| { readonly kind: "line"; readonly path: string; readonly line: FoundLine };

const rowKey = (row: FoundRow) =>
	row.kind === "file" ? row.file.path : `${row.path}\n${row.line.line}`;

/** The rows: each file, then its lines unless it's folded. */
export const foundRows = (files: readonly FoundFile[], folded: ReadonlySet<string>): FoundRow[] =>
	files.flatMap((file): FoundRow[] => {
		const shut = folded.has(file.path);
		const head: FoundRow = { kind: "file", file, folded: shut };
		return shut
			? [head]
			: [
					head,
					...file.lines.map((line) => ({ kind: "line" as const, path: file.path, line })),
				];
	});

/** A line with its matches marked, from a little before the first. */
const Marked = ({ line }: { line: FoundLine }) => {
	const { text, spans } = line;
	const first = spans[0]?.from ?? 0;
	const indent = text.length - text.trimStart().length;
	const from = first - indent > 24 ? first - 20 : Math.min(indent, first);
	const parts: React.ReactNode[] = from > indent ? ["…"] : [];
	let at = from;
	spans.forEach((span, i) => {
		parts.push(text.slice(at, span.from));
		parts.push(
			<mark key={i} className="rounded-[2px] bg-(--find-active-bg)/35 text-foreground">
				{text.slice(span.from, span.to)}
			</mark>
		);
		at = span.to;
	});
	parts.push(text.slice(at, at + 200));
	return <span className="min-w-0 flex-1 truncate whitespace-pre">{parts}</span>;
};

const Toggle = ({
	icon: Icon,
	label,
	on,
	onChange,
}: {
	icon: LucideIcon;
	label: string;
	on: boolean;
	onChange: (on: boolean) => void;
}) => (
	<button
		type="button"
		aria-label={label}
		aria-pressed={on}
		title={label}
		onClick={() => onChange(!on)}
		className="grid size-5 shrink-0 place-items-center rounded-[4px] text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-primary/25 aria-pressed:text-foreground"
	>
		<Icon aria-hidden size={14} strokeWidth={1.8} />
	</button>
);

const FIELD =
	"h-6 w-full min-w-0 rounded-[5px] border border-input bg-background px-1.5 text-[12px] text-foreground outline-none placeholder:text-muted-foreground focus:border-ring";

export const SearchView = ({ at, session }: { at: FilesAt; session: EditorSession }) => {
	const { t } = useI18n();
	const services = useServices();
	const typing = useFieldTyping();
	const { store, ask, now } = searchIn(session);
	const state = useStore(store);
	const { text, found, folded, more } = state;
	const field = useRef<HTMLInputElement>(null);
	const list = useRef<RowListHandle>(null);
	useAsked(services, () => {
		const input = field.current;
		if (!input) return;
		// What you picked in a file is what you most likely look for.
		const pane = panesOf(services).api()?.activePanel;
		const code = pane && codeOf(pane.id);
		const range = code?.hasTextFocus() ? code.getSelection() : null;
		const picked = range && !range.isEmpty() ? code!.getModel()?.getValueInRange(range) : null;
		if (picked && !picked.includes("\n")) ask({ text: picked, regex: false });
		input.focus();
		input.select();
	});

	const rows = useMemo(() => foundRows(found?.files ?? [], folded), [found, folded]);
	const fold = useCallback(
		(row: FoundRow, open?: boolean) => {
			if (row.kind !== "file") return false;
			const next = new Set(store.getState().folded);
			if (open ?? next.has(row.file.path)) next.delete(row.file.path);
			else next.add(row.file.path);
			store.setState({ folded: next });
			return true;
		},
		[store]
	);
	const open = (row: FoundRow, stay: boolean) => {
		if (row.kind === "file") return void fold(row);
		const span = row.line.spans[0];
		openAt(services, at, row.path, {
			preview: stay,
			quiet: stay,
			spot: {
				line: row.line.line,
				column: row.line.before + (span?.from ?? 0) + 1,
				length: span ? span.to - span.from : 0,
			},
		});
	};

	const said = (() => {
		if (text === "") return t("Type to search the files here.");
		if (!found) return t("Searching…");
		if (found.failure) return found.failure;
		if (found.lines === 0) return found.done ? t("Nothing found.") : t("Searching…");
		const inFiles = t("{{lines, number}} lines in {{count, number}} files", {
			lines: found.lines,
			count: found.files.length,
		});
		return found.truncated ? t("The first {{what}}", { what: inFiles }) : inFiles;
	})();

	return (
		<>
			<ViewTitle>{t("Search")}</ViewTitle>
			<div
				className="flex shrink-0 flex-col gap-1 px-2 pb-1.5"
				onKeyDown={(event) => {
					if (event.nativeEvent.isComposing) return;
					if (event.key === "Enter") {
						event.preventDefault();
						now();
					} else if (event.key === "ArrowDown" && rows.length > 0) {
						event.preventDefault();
						list.current?.focus();
					}
				}}
			>
				<div className="flex items-center gap-0.5 rounded-[5px] border border-input bg-background pr-0.5 focus-within:border-ring">
					<input
						ref={field}
						{...typing}
						type="text"
						aria-label={t("Search in files")}
						placeholder={t("Search")}
						value={text}
						onChange={(event) => ask({ text: event.target.value })}
						className="h-6 min-w-0 flex-1 bg-transparent px-1.5 text-[12px] text-foreground outline-none placeholder:text-muted-foreground"
					/>
					<Toggle
						icon={CaseSensitive}
						label={t("Match case")}
						on={state.case}
						onChange={(on) => ask({ case: on })}
					/>
					<Toggle
						icon={WholeWord}
						label={t("Whole words")}
						on={state.word}
						onChange={(on) => ask({ word: on })}
					/>
					<Toggle
						icon={Regex}
						label={t("Regular expression")}
						on={state.regex}
						onChange={(on) => ask({ regex: on })}
					/>
				</div>
				{more ? (
					<>
						<input
							{...typing}
							type="text"
							aria-label={t("Only in these files")}
							placeholder={t("Only in, such as src/**, *.ts")}
							value={state.include}
							onChange={(event) => ask({ include: event.target.value })}
							className={FIELD}
						/>
						<input
							{...typing}
							type="text"
							aria-label={t("Not in these files")}
							placeholder={t("Not in, such as *.test.ts")}
							value={state.exclude}
							onChange={(event) => ask({ exclude: event.target.value })}
							className={FIELD}
						/>
					</>
				) : null}
			</div>
			<div className="flex shrink-0 items-start gap-1 pr-2 pb-1 pl-3 text-[11.5px] text-muted-foreground">
				<p role="status" className="min-w-0 flex-1 wrap-anywhere">
					{said}
					{found && found.secrets > 0 ? (
						<span className="block">
							{t(
								"Skipped {{count, number}} files that look like they hold secrets.",
								{
									count: found.secrets,
								}
							)}
						</span>
					) : null}
				</p>
				<Toggle
					icon={Ellipsis}
					label={t("Pick which files to search")}
					on={more}
					onChange={(on) => store.setState({ more: on })}
				/>
			</div>
			{rows.length > 0 ? (
				<RowList
					ref={list}
					label={t("What it found")}
					rows={rows}
					keyOf={rowKey}
					onOpen={open}
					onFold={fold}
					onEscape={() => field.current?.focus()}
				>
					{(row) =>
						row.kind === "file" ? (
							<>
								<ChevronRight
									aria-hidden
									size={12}
									strokeWidth={2.2}
									className={cn(
										"shrink-0 text-muted-foreground",
										!row.folded && "rotate-90"
									)}
								/>
								<FileIcon path={row.file.path} />
								<span
									title={row.file.path}
									className="max-w-full shrink-0 truncate text-foreground"
								>
									{nameOf(row.file.path)}
								</span>
								<span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
									{folderOf(row.file.path)}
								</span>
								<span className="shrink-0 rounded-full bg-track px-1.5 text-[10.5px] text-secondary-foreground tabular-nums">
									{row.file.lines.length}
								</span>
							</>
						) : (
							<span
								title={row.line.text.trim()}
								className="flex min-w-0 flex-1 pl-[18px] font-mono text-[11.5px]"
							>
								<Marked line={row.line} />
							</span>
						)
					}
				</RowList>
			) : null}
		</>
	);
};
