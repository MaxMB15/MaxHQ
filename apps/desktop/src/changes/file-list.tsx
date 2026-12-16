// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The changed files with their diffs, as rows that fold. Only the rows near
// the view are in the page, and only they ask for their patches, so a
// checkout with thousands of changed files scrolls like a small one. The
// arrows go from file to file and Return folds one.

import { ChevronDown, ChevronRight, MessageSquare } from "lucide-react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
	type KeyboardEvent,
	memo,
	type Ref,
	useCallback,
	useEffect,
	useImperativeHandle,
	useMemo,
	useRef,
	useState,
} from "react";
import { useStore } from "zustand";

import { type DiffComments, DiffView } from "@/agent-view/diff-view";
import { OpenFileButtons, ROW_BUTTON } from "@/agent-view/open-in";
import { CopyIcon } from "@/components/copy-field";
import { Checkbox } from "@/components/ui/checkbox";
import { onReattach } from "@/layout/reattach";
import { cn } from "@/lib/utils";
import { FileLine } from "@/pulls/file-line";
import { SECONDARY } from "@/settings/controls";
import type { AgentId, ChangedFile, Changes } from "@maxhq/shared/bindings";
import {
	type ChangesComments,
	type CommentDraft,
	commentsOf,
	type LineComment,
	quotedLines,
	sitsIn,
} from "@maxhq/shared/changes/comments";
import { changeStatus, LONG_PATCH, noPatchText, patchLength } from "@maxhq/shared/changes/look";
import type { ChangesReader, HeldPatch } from "@maxhq/shared/changes/reader";
import { joinPath, separatorOf } from "@maxhq/shared/folders/path";
import { t, useI18n } from "@maxhq/shared/i18n";

const HEADER_PX = 34;
const LINE_PX = 19;

/** The file's path on its device. The list writes `/` on every one. */
export const pathIn = (root: string, path: string): string =>
	joinPath(root, path.replaceAll("/", separatorOf(root)));

// About how tall a row is before it's drawn: its header, its changed lines
// and a few around them.
const estimate = (file: ChangedFile, folded: boolean): number => {
	if (folded) return HEADER_PX;
	if (file.binary) return HEADER_PX + 34;
	const lines = file.additions + file.deletions;
	return HEADER_PX + (lines > LONG_PATCH ? 50 : Math.max(2, lines + 6) * LINE_PX);
};

const Quiet = ({ children }: { children: string }) => (
	<p className="px-3 py-2 text-[12px] text-muted-foreground">{children}</p>
);

/** Why a patch with no lines in it has none. */
const emptyText = (file: ChangedFile): string => {
	if (file.status === "added") return t("This file is empty.");
	return file.from ? t("Moved without other changes.") : t("Its contents are the same.");
};

// What's under a file's header.
const FileBody = ({
	file,
	held,
	error,
	comments,
}: {
	file: ChangedFile;
	held: HeldPatch | undefined;
	error: string | null;
	comments: DiffComments;
}) => {
	const { t } = useI18n();
	const [long, setLong] = useState(false);
	const patch = held?.patch ?? null;
	const lines = useMemo(() => (patch === null ? 0 : patchLength(patch)), [patch]);
	if (file.binary) return <Quiet>{noPatchText("binary")}</Quiet>;
	if (!held)
		return (
			<Quiet>
				{error === null
					? t("Reading the diff…")
					: t("Couldn't read the diff. {{reason}}", { reason: error })}
			</Quiet>
		);
	if (held.missing) return <Quiet>{noPatchText(held.missing)}</Quiet>;
	if (patch === null || lines === 0) return <Quiet>{emptyText(file)}</Quiet>;
	if (lines > LONG_PATCH && !long)
		return (
			<div className="px-3 py-2">
				<button type="button" className={SECONDARY} onClick={() => setLong(true)}>
					{t("Show all {{count, number}} lines", { count: lines })}
				</button>
			</div>
		);
	return <DiffView patch={patch} comments={comments} />;
};

type RowProps = {
	readonly agent: AgentId;
	readonly root: string;
	readonly base: string | null;
	readonly file: ChangedFile;
	readonly folded: boolean;
	readonly held: HeldPatch | undefined;
	readonly error: string | null;
	readonly notes: readonly LineComment[];
	readonly draft: CommentDraft | null;
	readonly comments: ChangesComments;
	/** Whether it goes in the commit being written, or null while none is. */
	readonly ticked: boolean | null;
	readonly onTick: (path: string, on: boolean) => void;
	readonly onFold: (path: string, folded: boolean) => void;
	readonly renderBox: (draft: CommentDraft) => React.ReactNode;
	readonly renderNote: (comment: LineComment) => React.ReactNode;
};

const DRAFT = "draft";

/** One file: its header, which folds it and stays at the top while you read it, and its diff. */
const FileSection = memo(
	({
		agent,
		root,
		base,
		file,
		folded,
		held,
		error,
		notes,
		draft,
		comments,
		ticked,
		onTick,
		onFold,
		renderBox,
		renderNote,
	}: RowProps) => {
		const { t } = useI18n();
		const { path } = file;
		const here = useMemo(
			() =>
				held
					? notes.filter((one) => one.id !== draft?.was?.id && sitsIn(one, path, held))
					: [],
			[notes, draft, held, path]
		);
		const writing = draft && held && sitsIn(draft, path, held) ? draft : null;
		const diff = useMemo<DiffComments>(
			() => ({
				selected: writing?.range ?? null,
				onSelect: (a, b) => {
					const lines = held?.patch ? quotedLines(held.patch, a, b) : null;
					if (!held || !lines) return;
					const { from, stamp, against } = held;
					comments.begin(agent, { ...lines, path, base, from, stamp, against });
				},
				notes: [
					...here.map((one) => ({ key: one.id, at: one.range.end })),
					...(writing ? [{ key: DRAFT, at: writing.range.end }] : []),
				],
				renderNote: (key) => {
					if (key === DRAFT) return writing ? renderBox(writing) : null;
					const comment = here.find((one) => one.id === key);
					return comment ? renderNote(comment) : null;
				},
			}),
			[agent, base, comments, held, here, path, renderBox, renderNote, writing]
		);
		const Chevron = folded ? ChevronRight : ChevronDown;
		return (
			<section aria-label={path}>
				<div className="sticky top-0 z-[3] flex h-[34px] items-center gap-1.5 border-b border-border bg-background pr-2 text-[12px]">
					{ticked === null ? null : (
						<Checkbox
							aria-label={t("Commit {{path}}", { path })}
							title={file.conflict ? t("Resolve its conflict first") : undefined}
							checked={ticked}
							disabled={file.conflict}
							onCheckedChange={(on) => onTick(path, on)}
							className="ml-2.5"
						/>
					)}
					<button
						type="button"
						data-file-header={path}
						aria-expanded={!folded}
						onClick={() => onFold(path, !folded)}
						className="flex h-full min-w-0 flex-1 items-center gap-2 pl-2 outline-none focus-visible:bg-accent"
					>
						<Chevron
							aria-hidden
							size={13}
							strokeWidth={2.2}
							className="shrink-0 text-muted-foreground"
						/>
						<FileLine
							status={changeStatus(file)}
							alert={file.conflict}
							path={path}
							from={file.from}
							size={file}
						>
							{notes.length > 0 ? (
								<span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground tabular-nums">
									<MessageSquare
										role="img"
										aria-label={t("Comments")}
										size={11}
										strokeWidth={2}
									/>
									{notes.length}
								</span>
							) : null}
						</FileLine>
					</button>
					{file.status === "removed" ? null : (
						<OpenFileButtons agent={agent} path={pathIn(root, path)} />
					)}
					<CopyIcon text={path} label={t("Copy path")} className={ROW_BUTTON} />
				</div>
				{folded ? null : (
					<div className="border-b border-border">
						<FileBody file={file} held={held} error={error} comments={diff} />
					</div>
				)}
			</section>
		);
	}
);
FileSection.displayName = "FileSection";

/** What the pane asks of the list. */
export type FileListHandle = {
	/** Goes to a file and focuses its header. */
	readonly show: (path: string) => void;
};

const NO_NOTES: readonly LineComment[] = [];

/** The files of a checkout, each with its diff. */
export const FileList = ({
	ref,
	agent,
	changes,
	reader,
	comments,
	left,
	onTick,
	renderBox,
	renderNote,
	onTop,
}: {
	ref: Ref<FileListHandle>;
	agent: AgentId;
	changes: Changes;
	reader: ChangesReader;
	comments: ChangesComments;
	/** The files left out of the commit being written, or null while none is. */
	left: ReadonlySet<string> | null;
	onTick: (path: string, on: boolean) => void;
	renderBox: (draft: CommentDraft) => React.ReactNode;
	renderNote: (comment: LineComment) => React.ReactNode;
	/** Hears which file is at the top of the view. */
	onTop: (path: string) => void;
}) => {
	const { t } = useI18n();
	const { files } = changes;
	const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
	const folded = useStore(reader.store, (state) => state.folded);
	const patches = useStore(reader.store, (state) => state.patches);
	const error = useStore(reader.store, (state) => state.patchError);
	const list = useStore(comments.store, (state) => commentsOf(state, agent));
	const draft = useStore(comments.store, (state) => state.drafts[agent] ?? null);
	const byFile = useMemo(() => {
		const found = new Map<string, LineComment[]>();
		for (const one of list) found.set(one.path, [...(found.get(one.path) ?? []), one]);
		return found;
	}, [list]);

	// The file whose header has focus stays in the page when it's scrolled
	// away, so the arrows go on from it.
	const [focused, setFocused] = useState<string | null>(null);
	const focusedAt = useMemo(
		() => (focused === null ? -1 : files.findIndex((file) => file.path === focused)),
		[files, focused]
	);

	// The app doesn't run the React compiler, and the virtualizer re-renders this itself.
	// eslint-disable-next-line react-hooks/incompatible-library
	const virtualizer = useVirtualizer({
		count: files.length,
		getScrollElement: () => scroller,
		estimateSize: (index) => {
			const file = files[index];
			return file ? estimate(file, folded.has(file.path)) : HEADER_PX;
		},
		getItemKey: (index) => files[index]?.path ?? index,
		overscan: 4,
		initialRect: { width: 800, height: 600 },
		// Files that come and go leave the one you're reading where it is, and
		// nothing follows the end.
		anchorTo: "end",
		scrollEndThreshold: -1,
		rangeExtractor: ({ startIndex, endIndex, overscan, count }) => {
			const from = Math.max(0, startIndex - overscan);
			const to = Math.min(count - 1, endIndex + overscan);
			const shown = Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
			if (focusedAt < 0 || (focusedAt >= from && focusedAt <= to)) return shown;
			return focusedAt < from ? [focusedAt, ...shown] : [...shown, focusedAt];
		},
	});
	const items = virtualizer.getVirtualItems();

	// The rows in view ask first, then the ones around them.
	const start = virtualizer.range?.startIndex ?? 0;
	const end = virtualizer.range?.endIndex ?? 0;
	const wanted = items
		.flatMap(({ index }) => {
			const file = files[index];
			if (!file || folded.has(file.path)) return [];
			const away = index < start ? start - index : Math.max(0, index - end);
			return [{ path: file.path, away }];
		})
		.sort((a, b) => a.away - b.away)
		.map(({ path }) => path);
	const wants = wanted.join("\n");
	useEffect(() => {
		reader.want(wants === "" ? [] : wants.split("\n"));
	}, [reader, wants]);

	const top = files[start]?.path;
	useEffect(() => {
		if (top !== undefined) onTop(top);
	}, [onTop, top]);

	// A pane in a background tab leaves the page, and the browser forgets how
	// far it was scrolled while the virtualizer still knows.
	useEffect(() => {
		if (!scroller) return;
		const restore = () => {
			if (scroller.clientHeight > 0)
				virtualizer.scrollToOffset(virtualizer.scrollOffset ?? 0);
		};
		let hidden = false;
		const observer = new ResizeObserver(() => {
			if (scroller.clientHeight === 0) hidden = true;
			else if (hidden) {
				hidden = false;
				restore();
			}
		});
		observer.observe(scroller);
		const stop = onReattach(scroller, restore);
		return () => {
			observer.disconnect();
			stop();
		};
	}, [scroller, virtualizer]);

	// A pane that opened over the one you typed in leaves nothing with focus,
	// so the arrows start on the first file.
	useEffect(() => {
		if (scroller && document.activeElement === document.body)
			scroller
				.querySelector<HTMLElement>("[data-file-header]")
				?.focus({ preventScroll: true });
	}, [scroller]);

	// Focus moves once the row it goes to is in the page.
	const goingTo = useRef<string | null>(null);
	const focusHeader = useCallback(
		(path: string): boolean => {
			const header = scroller?.querySelector<HTMLElement>(
				`[data-file-header="${CSS.escape(path)}"]`
			);
			header?.focus({ preventScroll: true });
			return header != null;
		},
		[scroller]
	);
	useEffect(() => {
		if (goingTo.current !== null && focusHeader(goingTo.current)) goingTo.current = null;
	});
	const goTo = (index: number, align: "start" | "auto") => {
		const file = files[index];
		if (!file) return;
		goingTo.current = file.path;
		setFocused(file.path);
		virtualizer.scrollToIndex(index, { align });
		if (focusHeader(file.path)) goingTo.current = null;
	};
	useImperativeHandle(ref, () => ({
		show: (path) => {
			goTo(
				files.findIndex((file) => file.path === path),
				"start"
			);
		},
	}));

	const onKeyDown = (event: KeyboardEvent) => {
		if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
		const header = (event.target as HTMLElement).closest<HTMLElement>("[data-file-header]");
		const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
		if (!header || step === 0) return;
		event.preventDefault();
		const at = files.findIndex((file) => file.path === header.dataset.fileHeader);
		// An open file that goes past the view comes to the top, so its diff shows.
		goTo(at + step, "start");
	};

	const onFold = useCallback(
		(path: string, fold: boolean) => {
			reader.fold(path, fold);
			// Folding a file from the middle of its diff would leave you in
			// whatever came after it.
			const item = virtualizer
				.getVirtualItems()
				.find(({ index }) => files[index]?.path === path);
			if (fold && item && item.start < (virtualizer.scrollOffset ?? 0))
				virtualizer.scrollToIndex(item.index, { align: "start" });
		},
		[files, reader, virtualizer]
	);

	return (
		<div
			ref={setScroller}
			role="group"
			aria-label={t("Changed files")}
			onKeyDown={onKeyDown}
			onFocus={(event) => {
				const header = event.target.closest<HTMLElement>("[data-file-header]");
				if (header) setFocused(header.dataset.fileHeader ?? null);
			}}
			className="relative min-w-0 flex-1 overflow-x-hidden overflow-y-auto [overflow-anchor:none]"
		>
			<div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
				{items.map((item) => {
					const file = files[item.index];
					if (!file) return null;
					return (
						<div
							key={item.key}
							ref={virtualizer.measureElement}
							data-index={item.index}
							// Placed by `top`, since a moved box's header wouldn't stick.
							className="absolute inset-x-0"
							style={{ top: item.start }}
						>
							<FileSection
								agent={agent}
								root={changes.root}
								base={changes.base}
								file={file}
								folded={folded.has(file.path)}
								held={patches.get(file.path)}
								error={error}
								notes={byFile.get(file.path) ?? NO_NOTES}
								draft={draft?.path === file.path ? draft : null}
								comments={comments}
								ticked={left && !file.conflict && !left.has(file.path)}
								onTick={onTick}
								onFold={onFold}
								renderBox={renderBox}
								renderNote={renderNote}
							/>
						</div>
					);
				})}
			</div>
			{changes.files_total > files.length ? (
				<p className="px-3 py-3 text-[12px] text-muted-foreground">
					{t("The first {{count, number}} of {{total, number}} changed files.", {
						count: files.length,
						total: changes.files_total,
					})}
				</p>
			) : null}
		</div>
	);
};

const JUMP_PX = 26;

/** A list of the files' names, to go to one. */
export const JumpList = ({
	files,
	current,
	onPick,
	className,
}: {
	files: readonly ChangedFile[];
	/** The file at the top of the view. */
	current: string | null;
	onPick: (path: string) => void;
	className?: string;
}) => {
	const { t } = useI18n();
	const [scroller, setScroller] = useState<HTMLElement | null>(null);
	// eslint-disable-next-line react-hooks/incompatible-library
	const virtualizer = useVirtualizer({
		count: files.length,
		getScrollElement: () => scroller,
		estimateSize: () => JUMP_PX,
		getItemKey: (index) => files[index]?.path ?? index,
		overscan: 8,
		initialRect: { width: 220, height: 600 },
	});
	const at = useMemo(() => files.findIndex((file) => file.path === current), [files, current]);
	useEffect(() => {
		if (at >= 0) virtualizer.scrollToIndex(at, { align: "auto" });
	}, [at, virtualizer]);
	return (
		<nav
			ref={setScroller}
			aria-label={t("Go to a file")}
			className={cn("overflow-x-hidden overflow-y-auto", className)}
		>
			<div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
				{virtualizer.getVirtualItems().map((item) => {
					const file = files[item.index];
					if (!file) return null;
					const cut = file.path.lastIndexOf("/") + 1;
					return (
						<button
							key={item.key}
							type="button"
							title={file.path}
							aria-current={file.path === current ? "true" : undefined}
							onClick={() => onPick(file.path)}
							className="absolute inset-x-0 flex h-[26px] items-center gap-1.5 px-2.5 text-left text-[11.5px] text-secondary-foreground hover:bg-accent hover:text-foreground aria-[current]:bg-selected aria-[current]:text-foreground"
							style={{ top: item.start }}
						>
							<span
								className={cn(
									"max-w-full shrink-0 truncate",
									file.conflict && "text-status-error-text",
									file.status === "removed" && "line-through"
								)}
							>
								{file.path.slice(cut)}
							</span>
							<span className="min-w-0 truncate text-[11px] text-muted-foreground">
								{file.path.slice(0, Math.max(0, cut - 1))}
							</span>
						</button>
					);
				})}
			</div>
		</nav>
	);
};
