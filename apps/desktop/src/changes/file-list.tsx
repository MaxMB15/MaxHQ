// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The changed files with their diffs, as rows that fold. Only the rows near
// the view are in the page, and only they ask for their patches, so a
// checkout with thousands of changed files scrolls like a small one. The
// arrows go from file to file, Return folds one and V marks it as viewed.
// The right arrow goes into a file's lines, where the arrows go from line to
// line, Shift picks more of them, C comments on them and Esc goes back. A
// diff is one stop for the keys, whatever its length.

import { Check, ChevronDown, ChevronRight, MessageSquare } from "lucide-react";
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

import { type DrawnLine, lineKey, linesInOrder } from "@/agent-view/diff-lines";
import { type DiffComments, DiffView } from "@/agent-view/diff-view";
import { OpenFileButtons, ROW_BUTTON } from "@/agent-view/open-in";
import { CopyIcon } from "@/components/copy-field";
import { Checkbox } from "@/components/ui/checkbox";
import { onReattach } from "@/layout/reattach";
import { cn } from "@/lib/utils";
import { FileLine } from "@/pulls/file-line";
import { SECONDARY } from "@/settings/controls";
import type { AgentId, ChangedFile, Changes, ChangesOf } from "@maxhq/shared/bindings";
import {
	type ChangesComments,
	type CommentDraft,
	commentsOf,
	type DiffRange,
	type DiffSpot,
	type LineComment,
	quotedLines,
	sitsIn,
} from "@maxhq/shared/changes/comments";
import {
	changeStatus,
	emptyPatchText,
	LONG_PATCH,
	noPatchText,
	patchLength,
} from "@maxhq/shared/changes/look";
import type { ChangesReader, HeldPatch } from "@maxhq/shared/changes/reader";
import { joinPath, separatorOf } from "@maxhq/shared/folders/path";
import { isViewed, type ViewedFiles } from "@maxhq/shared/changes/viewed";
import { useI18n } from "@maxhq/shared/i18n";

import { FILE_ROW, type FindList, rowOf } from "./find";
import { type Cursor, cursorRange, FileKeys, LineKeys, spokenLine } from "./line-keys";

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

// What's under a file's header.
const FileBody = ({
	file,
	held,
	error,
	comments,
	long,
	onLong,
	split,
	ignoreSpace,
	onDrawn,
}: {
	file: ChangedFile;
	held: HeldPatch | undefined;
	error: string | null;
	comments: DiffComments | undefined;
	/** Whether a long diff shows. */
	long: boolean;
	onLong: (path: string) => void;
	split: boolean;
	ignoreSpace: boolean;
	onDrawn: (path: string) => void;
}) => {
	const { t } = useI18n();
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
	if (held.missing) return <Quiet>{noPatchText(held.missing, ignoreSpace)}</Quiet>;
	if (patch === null || lines === 0) return <Quiet>{emptyPatchText(file)}</Quiet>;
	if (lines > LONG_PATCH && !long)
		return (
			<div className="px-3 py-2">
				<button type="button" className={SECONDARY} onClick={() => onLong(file.path)}>
					{t("Show all {{count, number}} lines", { count: lines })}
				</button>
			</div>
		);
	return (
		<DiffView
			patch={patch}
			comments={comments}
			split={split}
			onDrawn={() => onDrawn(file.path)}
		/>
	);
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
	/** Whether lines take comments. A commit's don't, since the files may have moved on. */
	readonly takesComments: boolean;
	readonly long: boolean;
	readonly onLong: (path: string) => void;
	readonly split: boolean;
	readonly ignoreSpace: boolean;
	readonly viewed: boolean;
	readonly onView: (path: string, viewed: boolean) => void;
	readonly onDrawn: (path: string) => void;
	/** The lines the keys are on, when they're in this file. */
	readonly cursor: DiffRange | null;
	/** Whether it goes in the commit being written, or null while none is. */
	readonly ticked: boolean | null;
	readonly onTick: (path: string, on: boolean) => void;
	readonly onFold: (path: string, folded: boolean) => void;
	readonly renderBox: (draft: CommentDraft) => React.ReactNode;
	readonly renderNote: (comment: LineComment) => React.ReactNode;
};

const DRAFT = "draft";

// Starts a comment on the lines between two spots of a file's diff.
const beginComment = (
	comments: ChangesComments,
	agent: AgentId,
	base: string | null,
	path: string,
	{ patch, from, stamp, against }: HeldPatch,
	a: DiffSpot,
	b: DiffSpot
) => {
	const lines = patch === null ? null : quotedLines(patch, a, b);
	if (lines) comments.begin(agent, { ...lines, path, base, from, stamp, against });
};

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
		takesComments,
		long,
		onLong,
		split,
		ignoreSpace,
		viewed,
		onView,
		onDrawn,
		cursor,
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
				selected: writing?.range ?? cursor,
				onSelect: (a, b) => {
					if (held) beginComment(comments, agent, base, path, held, a, b);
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
			[agent, base, comments, cursor, held, here, path, renderBox, renderNote, writing]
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
							quiet={viewed}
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
					<button
						type="button"
						aria-pressed={viewed}
						aria-label={t("Viewed {{path}}", { path })}
						title={t("Mark as viewed (V)")}
						onClick={() => onView(path, !viewed)}
						className="inline-flex h-[22px] shrink-0 cursor-pointer items-center gap-1 rounded-[5px] px-1.5 text-[11.5px] text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:text-foreground"
					>
						<span
							aria-hidden
							className={cn(
								"grid size-3 place-items-center rounded-[3px] border",
								viewed
									? "border-primary bg-primary text-primary-foreground"
									: "border-input"
							)}
						>
							{viewed ? <Check size={9} strokeWidth={3.4} /> : null}
						</span>
						<span className="hidden @min-[560px]/files:inline">{t("Viewed")}</span>
					</button>
					{file.status === "removed" ? null : (
						<OpenFileButtons agent={agent} path={pathIn(root, path)} />
					)}
					<CopyIcon text={path} label={t("Copy path")} className={ROW_BUTTON} />
				</div>
				{folded ? null : (
					<div
						data-diff-lines={path}
						role="group"
						aria-label={t("Lines of {{path}}", { path })}
						tabIndex={-1}
						className="border-b border-border outline-none"
					>
						<FileBody
							file={file}
							held={held}
							error={error}
							comments={takesComments ? diff : undefined}
							long={long}
							onLong={onLong}
							split={split}
							ignoreSpace={ignoreSpace}
							onDrawn={onDrawn}
						/>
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

// Where the keys are: on a file's header, in its lines, or in neither.
type KeysOn = "files" | "lines" | null;

/** The files of a checkout, each with its diff. */
export const FileList = ({
	ref,
	agent,
	changes,
	of,
	reader,
	comments,
	left,
	split,
	marks,
	onView,
	onTick,
	renderBox,
	renderNote,
	onTop,
	onFind,
	onDrawn,
}: {
	ref: Ref<FileListHandle>;
	agent: AgentId;
	changes: Changes;
	/** What the files are compared with. */
	of: ChangesOf;
	reader: ChangesReader;
	comments: ChangesComments;
	/** Whether diffs go side by side. */
	split: boolean;
	/** The files you've viewed. */
	marks: ViewedFiles;
	onView: (path: string, viewed: boolean) => void;
	/** The files left out of the commit being written, or null while none is. */
	left: ReadonlySet<string> | null;
	onTick: (path: string, on: boolean) => void;
	renderBox: (draft: CommentDraft) => React.ReactNode;
	renderNote: (comment: LineComment) => React.ReactNode;
	/** Hears which file is at the top of the view. */
	onTop: (path: string) => void;
	/** Hears what lets find go to a file, while the list is here. */
	onFind: (list: FindList | null) => void;
	/** Hears each file whose diff drew. */
	onDrawn: (path: string) => void;
}) => {
	const { t } = useI18n();
	const { files } = changes;
	const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
	const folded = useStore(reader.store, (state) => state.folded);
	const patches = useStore(reader.store, (state) => state.patches);
	const error = useStore(reader.store, (state) => state.patchError);
	const ignoreSpace = useStore(reader.store, (state) => state.ignoreSpace);
	// The long diffs you've opened, which stay open as you scroll.
	const [longs, setLongs] = useState<ReadonlySet<string>>(new Set());
	const onLong = useCallback(
		(path: string) => setLongs((open) => (open.has(path) ? open : new Set(open).add(path))),
		[]
	);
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
	const showFile = (index: number, align: "start" | "auto") =>
		virtualizer.scrollToIndex(index, { align });
	const goTo = (index: number, align: "start" | "auto") => {
		const file = files[index];
		if (!file) return;
		goingTo.current = file.path;
		setFocused(file.path);
		showFile(index, align);
		if (focusHeader(file.path)) goingTo.current = null;
	};

	// Scrolls so `rect` shows below its file's header, in the middle or, with
	// `near`, only as far as it takes.
	const bring = (rect: DOMRect, near = false) => {
		if (!scroller) return;
		const box = scroller.getBoundingClientRect();
		const head = box.top + HEADER_PX;
		if (rect.top >= head && rect.bottom <= box.bottom) return;
		const room = box.bottom - head - rect.height;
		const above = near ? (rect.top < head ? 0 : room) : room / 2;
		scroller.scrollTop += rect.top - head - Math.max(0, above);
	};

	// What find asks of the list, reading the latest render's files.
	const asks = useRef<Pick<FindList, "open" | "bring" | "top">>(null);
	useEffect(() => {
		asks.current = {
			open: (path, lines) => {
				if (lines) {
					reader.fold(path, false);
					onLong(path);
				}
				const row = scroller && rowOf(scroller, path)?.getBoundingClientRect();
				const box = scroller?.getBoundingClientRect();
				if (row && box && row.bottom > box.top && row.top < box.bottom) return;
				showFile(
					files.findIndex((file) => file.path === path),
					"start"
				);
			},
			bring,
			top: () => files[virtualizer.range?.startIndex ?? 0]?.path,
		};
	});
	useEffect(() => {
		if (!scroller) return;
		onFind({
			scroller,
			open: (path, lines) => asks.current?.open(path, lines),
			bring: (rect) => asks.current?.bring(rect),
			top: () => asks.current?.top(),
		});
		return () => onFind(null);
	}, [onFind, scroller]);
	useImperativeHandle(ref, () => ({
		show: (path) => {
			goTo(
				files.findIndex((file) => file.path === path),
				"start"
			);
		},
	}));

	const [cursor, setCursor] = useState<Cursor | null>(null);
	const [keysOn, setKeysOn] = useState<KeysOn>(null);
	const [spoken, setSpoken] = useState("");
	const takesComments = of.kind !== "commit";
	const linesOf = useCallback(
		(path: string) =>
			scroller?.querySelector<HTMLElement>(`[data-diff-lines="${CSS.escape(path)}"]`) ?? null,
		[scroller]
	);
	const putCursor = (path: string, line: DrawnLine, anchor: DiffSpot = line.spot) => {
		setCursor({ path, anchor, head: line.spot });
		setKeysOn("lines");
		setSpoken(spokenLine(line));
		bring(line.element.getBoundingClientRect(), true);
	};

	// Into a file's lines, at `spot` or at the first change you can see, or
	// that it has. A folded file opens first, and the next press goes in.
	const enterLines = (path: string, spot?: DiffSpot): boolean => {
		const box = linesOf(path);
		if (!box) return false;
		const lines = linesInOrder(box);
		const changed = lines.filter((one) => one.change !== null);
		const head = (scroller?.getBoundingClientRect().top ?? 0) + HEADER_PX;
		const line =
			(spot && lines.find((one) => lineKey(one.spot) === lineKey(spot))) ??
			changed.find((one) => one.element.getBoundingClientRect().top >= head) ??
			changed[0] ??
			lines[0];
		if (!line) return false;
		box.focus({ preventScroll: true });
		putCursor(path, line);
		return true;
	};

	const onHeaderKey = (event: KeyboardEvent, path: string): boolean => {
		if (event.shiftKey) return false;
		const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
		if (step !== 0) {
			const at = files.findIndex((file) => file.path === path);
			// An open file that goes past the view comes to the top, so its diff shows.
			goTo(at + step, "start");
			return true;
		}
		if (event.key === "ArrowRight") {
			if (folded.has(path)) reader.fold(path, false);
			else enterLines(path);
			return true;
		}
		if (event.key.toLowerCase() !== "v") return false;
		const file = files.find((one) => one.path === path);
		if (file) onView(path, !isViewed(marks, file, of));
		return true;
	};

	const onLineKey = (event: KeyboardEvent, path: string, box: HTMLElement): boolean => {
		const key = event.key.toLowerCase();
		if (key === "escape" || key === "arrowleft") return focusHeader(path);
		const lines = linesInOrder(box);
		const on = cursor?.path === path ? cursor : null;
		if (key === "c" || key === "enter") {
			const held = patches.get(path);
			if (!on || !held?.patch || !takesComments || event.shiftKey) return false;
			beginComment(comments, agent, changes.base, path, held, on.anchor, on.head);
			return true;
		}
		const step =
			key === "arrowdown" || key === "j" ? 1 : key === "arrowup" || key === "k" ? -1 : 0;
		if (step === 0) return false;
		const at = on ? lines.findIndex((one) => lineKey(one.spot) === lineKey(on.head)) : -1;
		const next = lines[Math.min(lines.length - 1, Math.max(0, at + step))];
		if (!on || at < 0) return enterLines(path, on?.head);
		if (next) putCursor(path, next, event.shiftKey ? on.anchor : next.spot);
		return true;
	};

	const onKeyDown = (event: KeyboardEvent) => {
		if (event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing) return;
		const target = event.target as HTMLElement;
		const header = target.closest<HTMLElement>("[data-file-header]")?.dataset.fileHeader;
		const box = target.dataset.diffLines;
		const done =
			header !== undefined
				? onHeaderKey(event, header)
				: box !== undefined && onLineKey(event, box, target);
		if (done) event.preventDefault();
	};

	// A comment's box takes the focus with it when it closes, so the keys go
	// back to the lines it was on, or to its file when they don't show.
	const written = useRef<CommentDraft | null>(null);
	useEffect(() => {
		const before = written.current;
		written.current = draft;
		if (!before || draft || document.activeElement !== document.body) return;
		if (!enterLines(before.path, before.range.end)) focusHeader(before.path);
	});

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
		<div className="flex min-w-0 flex-1 flex-col">
			<div
				ref={setScroller}
				role="group"
				aria-label={t("Changed files")}
				onKeyDown={onKeyDown}
				onFocus={(event) => {
					const { target } = event;
					const path = target.dataset.fileHeader ?? target.dataset.diffLines;
					if (path !== undefined) setFocused(path);
					// A click focuses these too, and only the keys need naming.
					const keyed = path !== undefined && target.matches(":focus-visible");
					const on = target.dataset.diffLines === undefined ? "files" : "lines";
					setKeysOn(keyed ? on : null);
					if (target.dataset.diffLines === undefined) setCursor(null);
				}}
				onBlur={(event) => {
					if (event.currentTarget.contains(event.relatedTarget)) return;
					setKeysOn(null);
					setCursor(null);
				}}
				className="@container/files relative min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto [overflow-anchor:none]"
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
								{...{ [FILE_ROW]: file.path }}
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
									takesComments={takesComments}
									long={longs.has(file.path)}
									onLong={onLong}
									split={split}
									ignoreSpace={ignoreSpace}
									viewed={isViewed(marks, file, of)}
									onView={onView}
									onDrawn={onDrawn}
									cursor={cursor?.path === file.path ? cursorRange(cursor) : null}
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
			<p aria-live="polite" className="sr-only">
				{spoken}
			</p>
			{keysOn === "files" ? (
				<FileKeys />
			) : keysOn === "lines" ? (
				<LineKeys comments={takesComments} />
			) : null}
		</div>
	);
};

const JUMP_PX = 26;

/** A list of the files' names, to go to one. */
export const JumpList = ({
	files,
	of,
	marks,
	current,
	onPick,
	className,
}: {
	files: readonly ChangedFile[];
	of: ChangesOf;
	/** The files you've viewed. */
	marks: ViewedFiles;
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
					const viewed = isViewed(marks, file, of);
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
							<Check
								role="img"
								aria-label={viewed ? t("Viewed") : undefined}
								aria-hidden={!viewed}
								size={11}
								strokeWidth={2.6}
								className={cn("shrink-0 text-primary", !viewed && "invisible")}
							/>
							<span
								className={cn(
									"max-w-full shrink-0 truncate",
									viewed && "text-muted-foreground",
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
