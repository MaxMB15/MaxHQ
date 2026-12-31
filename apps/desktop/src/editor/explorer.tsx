// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Explorer: the checkout's files as a tree. Only the rows you see are in
// the page, whatever the tree holds. One element takes the keys and the
// presses for all of them, so a row is only drawn. A click looks at a file
// and leaves your keys here, a double click or the open key goes to it.

import { useVirtualizer } from "@tanstack/react-virtual";
import {
	ChevronRight,
	Copy,
	CornerUpRight,
	FilePlus2,
	Folder,
	FolderOpen,
	FolderPlus,
	Lock,
	Pencil,
	Sparkles,
	Trash2,
	X,
} from "lucide-react";
import {
	type DragEvent,
	type KeyboardEvent,
	memo,
	type MouseEvent,
	useCallback,
	useEffect,
	useImperativeHandle,
	useMemo,
	useRef,
	useState,
} from "react";
import { useStore } from "zustand";

import { startFileDrag } from "@/agent-view/file-drag";
import { useServices } from "@/app/services";
import { Button } from "@/components/ui/button";
import { MenuItem, MenuSeparator, RightClickMenu } from "@/components/ui/menu";
import { useFieldTyping } from "@/composer/typing-prefs";
import { editorPanes, editorParams } from "@/layout/editor-tabs";
import { panesOf } from "@/layout/panes";
import { holdsCommand, keyHint, plainHint } from "@/layout/shortcuts";
import { cn } from "@/lib/utils";
import { writeClipboardText } from "@/native/clipboard";
import { onMac } from "@/native/platform";
import type { FilesAt, MarkKind } from "@maxhq/shared/bindings";
import { type ExplorerRow, explorerRows } from "@maxhq/shared/editor/explorer";
import { folderOf, inFolder, isUnder } from "@maxhq/shared/editor/paths";
import type { EditorSession } from "@maxhq/shared/editor/session";
import { nameOf } from "@maxhq/shared/folders/path";
import { useI18n } from "@maxhq/shared/i18n";

import { askAboutPath } from "./ask";
import {
	folderFor,
	make,
	move,
	nameProblem,
	openRow,
	remove,
	saidIn,
	unsay,
} from "./explorer-actions";
import { FileIcon } from "./file-icon";
import { MARK_LETTERS, MARK_TONES, markWord } from "./marks";
import { codeOf } from "./open-editors";
import { RevealItem } from "./reveal-item";
import { deviceAt, keyOf } from "./sessions";
import { TrustRow } from "./trust-row";

/** A row's height, in pixels. */
const ROW = 22;
/** How far each folder moves its rows in. */
const INDENT = 10;
/** The data type a row of the tree drags as, for the tree itself. */
const ROW_DRAG_TYPE = "application/x-maxhq-tree";
/** How long a drag rests on a closed folder before it opens. */
const SPRING_MS = 700;
/** How long you pause before typing starts a new name to find. */
const TYPE_MS = 800;
/** How long an Undo shows. */
const SAID_MS = 10_000;

/** A line of the list: a row of the tree, or the field that names a new one. */
type Line =
	| (ExplorerRow & { readonly naming?: undefined })
	| { readonly naming: "file" | "folder"; readonly depth: number };

type Editing =
	| { readonly kind: "file" | "folder"; readonly folder: string }
	| { readonly kind: "rename"; readonly path: string };

/** What the column's buttons do to the tree. */
export type ExplorerHandle = {
	readonly make: (kind: "file" | "folder") => void;
	readonly focus: () => void;
};

const Guides = ({ depth }: { depth: number }) =>
	Array.from({ length: depth }, (_, i) => (
		<span
			key={i}
			aria-hidden
			className="absolute inset-y-0 w-px bg-track opacity-0 transition-opacity group-hover/tree:opacity-100"
			style={{ left: 13 + i * INDENT }}
		/>
	));

/** The field that names a file, with the part before its ending picked. */
const NameField = ({
	name,
	label,
	problemOf,
	onDone,
}: {
	name: string;
	label: string;
	problemOf: (name: string) => string | null;
	/** Hears the name, or null when you gave up. */
	onDone: (name: string | null) => void;
}) => {
	const [text, setText] = useState(name);
	const typing = useFieldTyping();
	const done = useRef(false);
	const field = useRef<HTMLInputElement>(null);
	const problem = text === "" || text === name ? null : problemOf(text);
	const end = (next: string | null) => {
		if (done.current) return;
		done.current = true;
		onDone(next);
	};
	useEffect(() => {
		// A menu that opened it gives the focus back as it closes.
		const timer = setTimeout(() => {
			const input = field.current;
			input?.focus();
			const dot = name.lastIndexOf(".");
			input?.setSelectionRange(0, dot > 0 ? dot : name.length);
		});
		return () => clearTimeout(timer);
	}, [name]);
	return (
		<span className="relative min-w-0 flex-1">
			<input
				ref={field}
				value={text}
				{...typing}
				aria-label={label}
				aria-invalid={problem !== null}
				onChange={(event) => setText(event.target.value)}
				onKeyDown={(event) => {
					event.stopPropagation();
					if (event.nativeEvent.isComposing || event.keyCode === 229) return;
					if (event.key === "Escape") {
						event.preventDefault();
						end(null);
					} else if (event.key === "Enter") {
						event.preventDefault();
						if (problem === null) end(text === "" || text === name ? null : text);
					}
				}}
				onBlur={() => {
					// The app lost the focus, not the field.
					if (!document.hasFocus()) return;
					end(problem !== null || text === "" || text === name ? null : text);
				}}
				className={cn(
					"h-5 w-full rounded-[3px] border bg-background px-1 text-[12px] text-foreground outline-none",
					problem === null ? "border-ring" : "border-status-error"
				)}
			/>
			{problem === null ? null : (
				<span
					role="alert"
					className="absolute inset-x-0 top-5 z-20 rounded-b-[3px] border border-t-0 border-status-error bg-popover px-1.5 py-1 text-[11px] leading-snug whitespace-normal text-foreground shadow-md"
				>
					{problem}
				</span>
			)}
		</span>
	);
};

type RowProps = {
	readonly row: ExplorerRow;
	readonly index: number;
	readonly top: number;
	readonly current: boolean;
	readonly shown: boolean;
	readonly over: boolean;
	readonly id: string;
};

const Row = memo(({ row, index, top, current, shown, over, id }: RowProps) => {
	const { t } = useI18n();
	const { entry, depth, expanded, mark, note } = row;
	const pad = { top, height: ROW, paddingLeft: 6 + depth * INDENT };
	if (!entry)
		return (
			<div
				style={pad}
				className="absolute inset-x-0 flex items-center pr-2 text-[11.5px] text-muted-foreground"
			>
				<Guides depth={depth} />
				<span className="truncate pl-[15px]">
					{note === "reading"
						? t("Reading…")
						: note === "empty"
							? t("Nothing in here")
							: note === "refused"
								? t("This folder can't be read.")
								: t("The rest isn't shown. Search finds it.")}
				</span>
			</div>
		);
	const folder = entry.kind === "folder";
	const Icon = expanded ? FolderOpen : Folder;
	return (
		<div
			id={id}
			role="treeitem"
			aria-level={depth + 1}
			aria-expanded={folder ? expanded : undefined}
			aria-selected={current}
			data-index={index}
			draggable
			title={mark ? `${row.path}\n${markWord(mark)}` : row.path}
			style={pad}
			className={cn(
				"absolute inset-x-0 flex cursor-default items-center gap-1 pr-2 text-[12.5px] select-none",
				shown ? "bg-selected" : "hover:bg-accent",
				current &&
					"group-focus/tree:shadow-[inset_0_0_0_1px_var(--ring)] group-focus/tree:bg-selected",
				over && "bg-primary/20"
			)}
		>
			<Guides depth={depth} />
			<ChevronRight
				aria-hidden
				size={12}
				strokeWidth={2.2}
				className={cn(
					"shrink-0 text-muted-foreground transition-transform duration-75",
					!folder && "invisible",
					expanded && "rotate-90"
				)}
			/>
			<span
				className={cn(
					"flex min-w-0 flex-1 items-center gap-1.5",
					entry.ignored && "opacity-50"
				)}
			>
				{folder ? (
					<Icon
						aria-hidden
						size={14}
						strokeWidth={1.8}
						className="shrink-0 text-(--series-0)"
					/>
				) : (
					<FileIcon path={row.path} />
				)}
				<span
					className={cn(
						"truncate",
						mark
							? MARK_TONES[mark]
							: shown
								? "text-foreground"
								: "text-secondary-foreground",
						mark === "deleted" && "line-through"
					)}
				>
					{entry.name}
				</span>
				{entry.link ? (
					<CornerUpRight
						role="img"
						aria-label={t("A link")}
						size={10}
						className="shrink-0 text-muted-foreground"
					/>
				) : null}
				{entry.secret ? (
					<Lock
						role="img"
						aria-label={t("May hold a secret")}
						size={10}
						strokeWidth={2.2}
						className="shrink-0 text-muted-foreground"
					/>
				) : null}
			</span>
			{mark ? <Mark mark={mark} folder={folder} /> : null}
		</div>
	);
});
Row.displayName = "Row";

const Mark = ({ mark, folder }: { mark: MarkKind; folder: boolean }) =>
	folder ? (
		<span
			aria-hidden
			className={cn("size-1.5 shrink-0 rounded-full bg-current opacity-70", MARK_TONES[mark])}
		/>
	) : (
		<span
			aria-label={markWord(mark)}
			className={cn("w-3 shrink-0 text-center text-[11px] font-[550]", MARK_TONES[mark])}
		>
			{MARK_LETTERS[mark]}
		</span>
	);

/** The path of the file in front of you, when it's in this checkout. */
const useShownPath = (at: FilesAt): string | null => {
	const services = useServices();
	const key = keyOf(at);
	const [path, setPath] = useState<string | null>(null);
	useEffect(() => {
		let watching: { dispose: () => void } | null = null;
		let last: string | null = null;
		const stop = panesOf(services).watch((api) => {
			watching?.dispose();
			const look = () => {
				if (!api) return;
				const active = editorParams(api.activePanel);
				// Another kind of pane leaves the file you had last marked, while it's open.
				if (active) last = keyOf(active.at) === key ? active.path : null;
				const open = editorPanes(api).some((pane) => {
					const params = editorParams(pane)!;
					return params.path === last && keyOf(params.at) === key;
				});
				setPath(open ? last : null);
			};
			watching = api?.onDidActivePanelChange(look) ?? null;
			look();
		});
		return () => {
			watching?.dispose();
			stop();
		};
	}, [services, key]);
	return path;
};

/** What just happened, with its Undo. */
const SaidLine = () => {
	const { t } = useI18n();
	const services = useServices();
	const said = useStore(saidIn(services), (state) => state.said);
	useEffect(() => {
		if (!said?.undo) return;
		const timer = setTimeout(() => unsay(services), SAID_MS);
		return () => clearTimeout(timer);
	}, [said, services]);
	return (
		<div role="status" className="shrink-0">
			{said ? (
				<div
					className={cn(
						"mx-2 my-1.5 flex min-h-[28px] items-center gap-1 rounded-[7px] border py-1 pr-1 pl-2 text-[11.5px]",
						said.undo
							? "border-track bg-background text-foreground"
							: "border-status-error/30 bg-status-error/8 text-status-error-text"
					)}
				>
					<span className="min-w-0 flex-1 wrap-anywhere">{said.text}</span>
					{said.undo ? (
						<button
							type="button"
							onClick={() => void said.undo?.()}
							className="h-5 shrink-0 rounded-md px-1.5 font-semibold text-foreground-strong hover:bg-border"
						>
							{t("Undo")}
						</button>
					) : null}
					<button
						type="button"
						aria-label={t("Dismiss")}
						onClick={() => unsay(services)}
						className="grid size-[18px] shrink-0 place-items-center rounded-[5px] text-muted-foreground hover:bg-border hover:text-foreground"
					>
						<X aria-hidden size={11} strokeWidth={2.4} />
					</button>
				</div>
			) : null}
		</div>
	);
};

// Where each checkout's tree was scrolled to, for when you come back to it.
const scrolled = new Map<string, number>();

export const Explorer = ({
	at,
	session,
	point,
	ref,
}: {
	at: FilesAt;
	session: EditorSession;
	/** The row to point out, and the ask it came with. */
	point: { readonly path: string; readonly count: number } | null;
	ref: React.Ref<ExplorerHandle>;
}) => {
	const { t } = useI18n();
	const services = useServices();
	const { explorer } = session;
	const state = useStore(explorer.store);
	const key = keyOf(at);
	const rows = useMemo(() => explorerRows(state), [state]);
	const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
	// What asks for your keys can come before the list draws again.
	const tree = useRef<HTMLDivElement | null>(null);
	const mount = useCallback((element: HTMLDivElement | null) => {
		tree.current = element;
		setScroller(element);
	}, []);
	const [current, setCurrent] = useState<string | null>(null);
	const [editing, setEditing] = useState<Editing | null>(null);
	const [menuOn, setMenuOn] = useState<ExplorerRow | null>(null);
	const [over, setOver] = useState<string | null>(null);
	const shown = useShownPath(at);
	const find = useRef({ text: "", at: 0 });
	const spring = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	// The path a drag carries, which its events can't read until the drop.
	const dragged = useRef<string | null>(null);

	const lines = useMemo((): readonly Line[] => {
		if (!editing || editing.kind === "rename") return rows;
		const above = editing.folder === "" ? -1 : rows.findIndex((r) => r.path === editing.folder);
		const depth = above < 0 ? 0 : rows[above]!.depth + 1;
		return [
			...rows.slice(0, above + 1),
			{ naming: editing.kind, depth },
			...rows.slice(above + 1),
		];
	}, [rows, editing]);
	const indexOf = useCallback(
		(path: string | null) =>
			path === null
				? -1
				: lines.findIndex((l) => !l.naming && l.entry !== null && l.path === path),
		[lines]
	);

	// eslint-disable-next-line react-hooks/incompatible-library
	const virtualizer = useVirtualizer({
		count: lines.length,
		getScrollElement: () => scroller,
		estimateSize: () => ROW,
		overscan: 12,
		initialOffset: () => scrolled.get(key) ?? 0,
		initialRect: { width: 260, height: 600 },
	});
	useEffect(() => {
		if (!scroller) return;
		const keep = () => scrolled.set(key, scroller.scrollTop);
		scroller.addEventListener("scroll", keep, { passive: true });
		return () => scroller.removeEventListener("scroll", keep);
	}, [scroller, key]);

	// Goes to a row once it's in the tree, which reading its folders can take a moment.
	const [seek, setSeek] = useState<string | null>(null);
	useEffect(() => {
		const index = indexOf(seek);
		if (index < 0) return;
		setSeek(null);
		setCurrent(seek);
		virtualizer.scrollToIndex(index, { align: "auto" });
	}, [seek, indexOf, virtualizer]);
	const goTo = useCallback(
		(path: string) => {
			setSeek(path);
			void explorer.reveal(path);
		},
		[explorer]
	);
	// The tree goes along with the file in front of you.
	const [followed, setFollowed] = useState<string | null>(null);
	if (shown !== followed) {
		setFollowed(shown);
		if (shown !== null && shown !== current) setSeek(shown);
	}
	useEffect(() => {
		if (shown !== null) void explorer.reveal(shown);
	}, [shown, explorer]);
	useEffect(() => {
		if (!point) return;
		goTo(point.path);
	}, [point, goTo]);

	const rowAt = (index: number): ExplorerRow | null => {
		const line = lines[index];
		return line && !line.naming && line.entry ? line : null;
	};
	const selected = rowAt(indexOf(current));
	const isFolder = (row: ExplorerRow) => row.entry?.kind === "folder";
	const open = (row: ExplorerRow, how: { quiet: boolean; preview: boolean; split?: boolean }) => {
		if (isFolder(row)) return void explorer.toggle(row.path);
		openRow(services, at, row.path, how);
	};
	const begin = (next: Editing) => {
		if (next.kind !== "rename" && next.folder !== "") void explorer.toggle(next.folder, true);
		setEditing(next);
	};
	const beginNew = (kind: "file" | "folder", row: ExplorerRow | null) =>
		begin({ kind, folder: row ? folderFor(row.path, isFolder(row)) : "" });
	const focus = () => tree.current?.focus();
	useImperativeHandle(ref, () => ({ make: (kind) => beginNew(kind, selected), focus }));

	const select = (index: number, step: 1 | -1) => {
		// A line that only says something of its folder is passed over.
		for (let i = index; i >= 0 && i < lines.length; i += step) {
			const row = rowAt(i);
			if (!row) continue;
			setCurrent(row.path);
			virtualizer.scrollToIndex(i, { align: "auto" });
			return;
		}
	};

	const onKeyDown = (event: KeyboardEvent) => {
		if (event.nativeEvent.isComposing || editing) return;
		const index = indexOf(current);
		const page = Math.max(1, Math.floor((scroller?.clientHeight ?? ROW) / ROW) - 1);
		const command = holdsCommand(event);
		const typing = event.key.length === 1;
		// Any other key ends the name you were typing.
		if (!typing) find.current = { text: "", at: 0 };
		const take = (run: () => void) => {
			event.preventDefault();
			run();
		};
		const plain = !event.metaKey && !event.ctrlKey && !event.altKey;
		if (command && event.key === "ArrowDown" && selected)
			return take(() => open(selected, { quiet: false, preview: false }));
		if (command && event.key.toLowerCase() === "z" && !event.shiftKey) {
			const undo = saidIn(services).getState().said?.undo;
			if (undo) take(() => void undo());
			return;
		}
		if (selected && (onMac() ? command && event.key === "Backspace" : event.key === "Delete"))
			return take(() => void remove(services, at, session, selected.path));
		if (!plain) return;
		switch (event.key) {
			case "ArrowDown":
				return take(() => select(index + 1, 1));
			case "ArrowUp":
				return take(() => select(index < 0 ? lines.length - 1 : index - 1, -1));
			case "Home":
				return take(() => select(0, 1));
			case "End":
				return take(() => select(lines.length - 1, -1));
			case "PageDown":
				return take(() => select(Math.min(lines.length - 1, index + page), -1));
			case "PageUp":
				return take(() => select(Math.max(0, index - page), 1));
			case "ArrowRight":
				return take(() => {
					if (!selected || !isFolder(selected)) return;
					if (selected.expanded) select(index + 1, 1);
					else void explorer.toggle(selected.path, true);
				});
			case "ArrowLeft":
				return take(() => {
					if (!selected) return;
					if (selected.expanded) void explorer.toggle(selected.path, false);
					else select(indexOf(folderOf(selected.path)), 1);
				});
			case "Enter":
				if (!selected) return;
				// A Mac's Finder renames with it, and other systems open.
				return take(() =>
					onMac()
						? begin({ kind: "rename", path: selected.path })
						: open(selected, { quiet: false, preview: false })
				);
			case "F2":
				if (selected) take(() => begin({ kind: "rename", path: selected.path }));
				return;
			case "Escape": {
				const pane = panesOf(services).api()?.activePanel;
				const code = pane && codeOf(pane.id);
				if (code) take(() => code.focus());
				return;
			}
		}
		// A space is part of a name only while you type one.
		if (event.key === " " && Date.now() - find.current.at > TYPE_MS) {
			if (selected) take(() => open(selected, { quiet: true, preview: true }));
			return;
		}
		if (!typing) return;
		take(() => {
			const now = Date.now();
			const { text, at: last } = find.current;
			const typed = (now - last > TYPE_MS ? "" : text) + event.key.toLowerCase();
			find.current = { text: typed, at: now };
			// The same letter again goes on to the next one.
			const from = typed.length === 1 ? index + 1 : Math.max(0, index);
			for (let i = 0; i < lines.length; i += 1) {
				const to = (from + i) % lines.length;
				const row = rowAt(to);
				if (row?.entry?.name.toLowerCase().startsWith(typed)) return select(to, 1);
			}
		});
	};

	const rowOf = (target: EventTarget): ExplorerRow | null => {
		const element = target instanceof Element ? target.closest("[data-index]") : null;
		return element ? rowAt(Number(element.getAttribute("data-index"))) : null;
	};
	const onClick = (event: MouseEvent) => {
		const row = rowOf(event.target);
		if (!row) return setCurrent(null);
		setCurrent(row.path);
		const beside = event.altKey || holdsCommand(event);
		if (isFolder(row))
			return event.detail > 1 ? undefined : open(row, { quiet: true, preview: true });
		// The second click of a double one keeps what the first only showed.
		if (event.detail > 1) return open(row, { quiet: false, preview: false });
		open(row, { quiet: true, preview: true, ...(beside ? { split: true } : {}) });
	};
	const onContextMenu = (event: MouseEvent) => {
		const row = rowOf(event.target);
		setMenuOn(row);
		if (row) setCurrent(row.path);
	};

	const onDragStart = (event: DragEvent) => {
		const row = rowOf(event.target);
		const { root } = state;
		const device = deviceAt(services.view.getState().view, at);
		if (!row || !root || !device) return event.preventDefault();
		dragged.current = row.path;
		if (at.kind === "agent")
			startFileDrag(event.dataTransfer, {
				device,
				agent: at.agent,
				path: `${root.path.replace(/\/$/, "")}/${row.path}`,
				name: nameOf(row.path),
				kind: isFolder(row) ? "folder" : "file",
				mime: null,
				bytes: null,
			});
		event.dataTransfer.effectAllowed = "copyMove";
		event.dataTransfer.setData(ROW_DRAG_TYPE, row.path);
	};
	// The folder a drag would land in, or null where it can't.
	const landing = (event: DragEvent): string | null => {
		const from = dragged.current;
		if (from === null || !event.dataTransfer.types.includes(ROW_DRAG_TYPE)) return null;
		const row = rowOf(event.target);
		const folder = row ? folderFor(row.path, isFolder(row)) : "";
		return folder === folderOf(from) || isUnder(folder, from) ? null : folder;
	};
	const onDragOver = (event: DragEvent) => {
		const folder = landing(event);
		if (folder === null) return setOver(null);
		event.preventDefault();
		event.stopPropagation();
		event.dataTransfer.dropEffect = "move";
		if (folder === over) return;
		setOver(folder);
		clearTimeout(spring.current);
		if (folder !== "" && !state.expanded.has(folder))
			spring.current = setTimeout(() => void explorer.toggle(folder, true), SPRING_MS);
	};
	const endDrag = () => {
		clearTimeout(spring.current);
		dragged.current = null;
		setOver(null);
	};
	const onDrop = (event: DragEvent) => {
		const folder = landing(event);
		const from = dragged.current;
		endDrag();
		if (folder === null || from === null) return;
		event.preventDefault();
		event.stopPropagation();
		void move(services, at, session, from, inFolder(folder, nameOf(from)));
	};
	useEffect(() => () => clearTimeout(spring.current), []);

	const named = (name: string | null) => {
		const was = editing;
		setEditing(null);
		focus();
		if (name === null || !was) return;
		if (was.kind === "rename")
			void move(services, at, session, was.path, inFolder(folderOf(was.path), name));
		else void make(services, at, session, was.folder, name, was.kind);
	};
	const namesIn = (folder: string) =>
		new Set(state.folders.get(folder)?.entries.map((entry) => entry.name));

	const absolute = (path: string) => `${state.root?.path.replace(/\/$/, "") ?? ""}/${path}`;
	const menu = (
		<>
			{menuOn && !isFolder(menuOn) ? (
				<MenuItem
					icon={CornerUpRight}
					label={t("Open beside")}
					onClick={() => open(menuOn, { quiet: false, preview: false, split: true })}
				/>
			) : null}
			<MenuItem
				icon={FilePlus2}
				label={t("New file…")}
				onClick={() => beginNew("file", menuOn)}
			/>
			<MenuItem
				icon={FolderPlus}
				label={t("New folder…")}
				onClick={() => beginNew("folder", menuOn)}
			/>
			{menuOn ? (
				<>
					<MenuSeparator />
					<MenuItem
						icon={Sparkles}
						label={t("Ask an agent about this")}
						onClick={() => askAboutPath(services, at, menuOn.path)}
					/>
					<MenuSeparator />
					<RevealItem at={at} path={absolute(menuOn.path)} />
					<MenuItem
						icon={Copy}
						label={t("Copy path")}
						onClick={() => void writeClipboardText(absolute(menuOn.path))}
					/>
					<MenuItem
						icon={Copy}
						label={t("Copy relative path")}
						onClick={() => void writeClipboardText(menuOn.path)}
					/>
					<MenuSeparator />
					<MenuItem
						icon={Pencil}
						label={t("Rename…")}
						keys={onMac() ? "⏎" : "F2"}
						onClick={() => begin({ kind: "rename", path: menuOn.path })}
					/>
					<MenuItem
						icon={Trash2}
						label={t("Delete")}
						keys={
							onMac()
								? keyHint({ label: "⌫", code: "" })
								: plainHint({ mac: "⌫", other: "Delete" })
						}
						danger
						onClick={() => void remove(services, at, session, menuOn.path)}
					/>
				</>
			) : null}
		</>
	);

	if (!state.root && state.failure)
		return (
			<div className="flex flex-col items-start gap-2 px-3 py-2">
				<p className="text-[12px] wrap-anywhere text-muted-foreground">{state.failure}</p>
				<Button size="sm" onClick={() => void explorer.start()}>
					{t("Try again")}
				</Button>
			</div>
		);
	const cursor = indexOf(current);
	const items = virtualizer.getVirtualItems();
	return (
		<>
			<TrustRow at={at} session={session} />
			<RightClickMenu items={menu} width="md">
				<div
					ref={mount}
					role="tree"
					aria-label={t("Files")}
					aria-activedescendant={cursor >= 0 ? `tree-${cursor}` : undefined}
					aria-busy={state.reading.size > 0}
					tabIndex={0}
					onKeyDown={onKeyDown}
					onFocus={() => {
						// With nothing picked, a new file goes in the top folder.
						if (current === null) setCurrent(shown);
					}}
					onClick={onClick}
					onContextMenu={onContextMenu}
					onDragStart={onDragStart}
					onDragOver={onDragOver}
					onDragLeave={(event) => {
						if (!event.currentTarget.contains(event.relatedTarget as Node | null))
							setOver(null);
					}}
					onDragEnd={endDrag}
					onDrop={onDrop}
					className={cn(
						"group/tree min-h-0 flex-1 overflow-x-hidden overflow-y-auto outline-none",
						over === "" && "bg-primary/8"
					)}
				>
					<div
						className="relative w-full"
						style={{ height: virtualizer.getTotalSize() + ROW }}
					>
						{items.map((item) => {
							const line = lines[item.index];
							if (!line) return null;
							const renaming =
								!line.naming &&
								line.entry !== null &&
								editing?.kind === "rename" &&
								editing.path === line.path;
							if (line.naming || renaming) {
								const path = line.naming ? null : line.path;
								const folder =
									path !== null
										? folderOf(path)
										: editing && editing.kind !== "rename"
											? editing.folder
											: "";
								return (
									<div
										key="naming"
										className="absolute inset-x-0 z-10 flex items-center gap-1.5 pr-2"
										style={{
											top: item.start,
											height: ROW,
											paddingLeft: 22 + line.depth * INDENT,
										}}
									>
										{(
											line.naming ? line.naming === "folder" : isFolder(line)
										) ? (
											<Folder
												aria-hidden
												size={14}
												strokeWidth={1.8}
												className="shrink-0 text-(--series-0)"
											/>
										) : (
											<FileIcon path={path ?? ""} />
										)}
										<NameField
											name={path === null ? "" : nameOf(path)}
											label={
												path === null
													? line.naming === "folder"
														? t("The new folder's name")
														: t("The new file's name")
													: t("Rename {{name}}", { name: nameOf(path) })
											}
											problemOf={(name) =>
												nameProblem(name, {
													fresh: path === null,
													taken: namesIn(folder),
												})
											}
											onDone={named}
										/>
									</div>
								);
							}
							return (
								<Row
									key={`${line.path}\n${line.note ?? ""}`}
									id={`tree-${item.index}`}
									row={line}
									index={item.index}
									top={item.start}
									current={item.index === cursor}
									shown={line.entry !== null && line.path === shown}
									over={over !== null && over !== "" && over === line.path}
								/>
							);
						})}
					</div>
				</div>
			</RightClickMenu>
			<SaidLine />
		</>
	);
};
