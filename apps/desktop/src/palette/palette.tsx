// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The command palette, which ⌘K opens over the window: a search field over
// one list of the agents on every device, the projects, notes, devices and
// settings, and the commands that can run now. Focus stays in the field
// while the arrows move through the list. Enter opens the line or runs it,
// ⌘Enter opens an agent, a message or a note in a split, and Esc closes the
// palette and puts focus back where it was. Before you type, it lists the
// agents that need you, the ones you opened last and the commonest commands,
// and a leading > keeps only the commands.
//
// It opens and closes with no motion, so it's there at once. What it lists
// is put together when it opens and when the view changes, never for a key.
//
// The devices search what was said in their agents' conversations once
// typing pauses, and those messages come last, so a late answer never moves
// the lines above it.

import { t as translate, useI18n } from "@maxhq/shared/i18n";

import { Dialog } from "@base-ui/react/dialog";
import {
	ChevronRight,
	Folder,
	MessageSquareText,
	NotebookText,
	Search,
	Settings,
} from "lucide-react";
import {
	type CSSProperties,
	type KeyboardEvent,
	memo,
	type ReactNode,
	useCallback,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { useStore } from "zustand";

import { jumpToMessage } from "@/agent-view/jump";
import { goToWaiting, openAgent } from "@/app/open-agent";
import { type Services, useServices, useSteadyView, useUi } from "@/app/services";
import { type EditorChoice, OpenInSetup, useEditorOpening } from "@/agent-view/open-in";
import { Marked } from "@/components/marked";
import { ActivityDot, ConnectionDot } from "@/components/status/dots";
import {
	focusComposer,
	holdsCommand,
	keyHint,
	matches,
	plainHint,
	SHORTCUTS,
} from "@/layout/shortcuts";
import { cn } from "@/lib/utils";
import { openNewAgent } from "@/new-agent/store";
import { openNote } from "@/notes/open";
import { buildIndex } from "@/settings/page/cards";
import { findIn, highlight, type Span } from "@/settings/search";
import { openSettings } from "@/settings/store";
import { noticesOf } from "@/sidebar/notices";
import { useUpdatePlan } from "@/sidebar/update-capsule";
import { updateRunOf } from "@/sidebar/update-run";
import { forkableTurns } from "@maxhq/shared/agent-view/fork";
import type { AgentId, Timestamp, TurnId, WorkspaceId } from "@maxhq/shared/bindings";
import { isActive } from "@maxhq/shared/fleet/update-view";
import { useNow } from "@maxhq/shared/lib/clock";
import { hasWord } from "@maxhq/shared/lib/words";
import {
	agentEntries,
	deviceEntries,
	type Entry,
	groupTitle,
	messageGroup,
	noteEntries,
	type PaletteTarget,
	projectEntries,
	startGroups,
} from "@maxhq/shared/palette/entries";
import {
	indexPalette,
	type PaletteGroup,
	type PaletteSource,
	readQuery,
	searchPalette,
} from "@maxhq/shared/palette/rank";
import {
	type ConversationsState,
	createConversations,
	type NoAnswer,
	searchDevices,
} from "@maxhq/shared/find/conversations";
import { agentLook, agentStatusText } from "@maxhq/shared/status/activity";
import { deviceLook } from "@maxhq/shared/status/connection";
import { lastForkTurn } from "@maxhq/shared/timeline/fork-turn";
import { sharedTimeline } from "@maxhq/shared/timeline/registry";
import { createTimelineStore } from "@maxhq/shared/timeline/store";
import { showFailure } from "@maxhq/shared/ui/inbox-notice";
import type { ViewState } from "@maxhq/shared/view/replica";
import { linkContext, needsYou } from "@maxhq/shared/view/select";
import { BACKDROP, POPUP } from "@/workspaces/new-workspace";

import { commandEntries } from "./commands";
import { loadRecent } from "./recent";
import { settingEntries } from "./settings";
import { closePalette, focusedBefore, usePaletteOpen } from "./store";

/** How often the list works out again what the clock changes, such as a snooze that ends. */
const CLOCK_MS = 30_000;

// An agent that runs in a terminal has no composer to type in. Focus leaves
// the one it was in, so what you type next doesn't go to another agent.
const letGo = (): void => {
	if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
};

/** Does what an entry stands for. `split` opens an agent or a note beside the focused pane. */
const follow = (services: Services, target: PaletteTarget, split: boolean): void => {
	switch (target.kind) {
		case "agent":
			letGo();
			openAgent(services, target.agent, { split });
			focusComposer(services);
			// One that waits on you opens at the card it waits on, as ⌘J does.
			return goToWaiting(services, target.agent);
		case "message":
			letGo();
			jumpToMessage(services, target, { split });
			return focusComposer(services);
		case "project":
			return openNewAgent(services, target.project);
		case "note":
			letGo();
			openNote(services, target.project, target.note, { split });
			return focusComposer(services);
		case "device":
			return services.ui.getState().selectLink(target.link);
		case "setting":
			return openSettings(services, target.place);
		case "command":
			return target.run();
	}
};

const NO_TIMELINE = createTimelineStore();

// The turn "Fork from here" forks after, from the timeline the agent's pane
// has open. An agent that can't be forked has none opened for it.
const useNewestForkTurn = (view: ViewState, agent: AgentId | undefined): TurnId | null => {
	const { source } = useServices();
	const forkable = agent === undefined ? "none" : forkableTurns(view, agent);
	const store =
		agent === undefined || forkable === "none"
			? NO_TIMELINE
			: sharedTimeline(source, agent).store;
	return useStore(
		store,
		useCallback((s) => lastForkTurn(s, forkable), [forkable])
	);
};

// Everything the palette lists, put together again only when something in it
// changed.
const useSources = (
	view: ViewState,
	now: Timestamp,
	onAskEditor: (workspace: WorkspaceId, editor: EditorChoice) => void
): readonly PaletteSource<PaletteTarget>[] => {
	const { language } = useI18n();
	const services = useServices();
	const selected = useUi((s) => s.selectedAgent);
	const agent = selected === null ? undefined : view.tables.agent.get(selected);
	const workspace = agent?.workspace;
	const forkTurn = useNewestForkTurn(view, agent?.id);
	const ask = useCallback(
		(editor: EditorChoice) => {
			if (workspace !== undefined) onAskEditor(workspace, editor);
		},
		[workspace, onAskEditor]
	);
	const fail = useCallback((text: string) => showFailure(noticesOf(services), text), [services]);
	const editor = useEditorOpening(workspace, ask, fail);
	const plan = useUpdatePlan(view);
	const updating = useStore(
		updateRunOf(services),
		(s) => s.run?.devices.some((d) => isActive(d.status)) ?? false
	);
	return useMemo(
		() => [
			{ id: "agent", entries: agentEntries(view, now) },
			{ id: "project", entries: projectEntries(view) },
			{ id: "note", entries: noteEntries(view) },
			{ id: "device", entries: deviceEntries(view) },
			{
				id: "command",
				entries: commandEntries(services, {
					view,
					now,
					agent,
					forkTurn,
					editor,
					updates: updating ? null : plan,
				}),
			},
			{ id: "setting", entries: settingEntries(buildIndex(view)) },
		],
		// The texts change with the language.
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[services, view, now, agent, forkTurn, editor, plan, updating, language]
	);
};

const ICON = "shrink-0 text-muted-foreground";

// The sidebar's dot for an agent or a device, and a picture for the rest.
const Mark = ({
	target,
	view,
	now,
}: {
	target: PaletteTarget;
	view: ViewState;
	now: Timestamp;
}): ReactNode => {
	switch (target.kind) {
		case "agent": {
			const agent = view.tables.agent.get(target.agent);
			return agent ? (
				<ActivityDot look={agentLook(agent, now)} label={agentStatusText(agent, now)} />
			) : null;
		}
		case "device": {
			const link = view.tables.device_link.get(target.link);
			return link ? (
				<ConnectionDot look={deviceLook(linkContext(view, link))} size={10} decorative />
			) : null;
		}
		case "message":
			return <MessageSquareText aria-hidden size={14} strokeWidth={1.9} className={ICON} />;
		case "project":
			return <Folder aria-hidden size={14} strokeWidth={1.9} className={ICON} />;
		case "note":
			return <NotebookText aria-hidden size={14} strokeWidth={1.9} className={ICON} />;
		case "setting":
			return <Settings aria-hidden size={14} strokeWidth={1.9} className={ICON} />;
		case "command":
			return <ChevronRight aria-hidden size={14} strokeWidth={2.2} className={ICON} />;
	}
};

// The text after the title: the entry's own, or the term that has the words
// neither the title nor that text has, such as a setting's label.
const detailSpans = (entry: Entry, words: readonly string[]): readonly Span[] => {
	const missing = words.filter(
		(word) => !hasWord(entry.title, word) && !hasWord(entry.detail, word)
	);
	const term =
		missing.length > 0 ? findIn({ title: "", terms: entry.terms }, missing)?.term : null;
	return term ?? highlight(entry.detail, words);
};

// Kept as it is while its own props stay the same, so an arrow key draws
// only the line it leaves and the one it comes to.
const Line = memo(function Line({
	id,
	entry,
	words,
	active,
	view,
	now,
	onPoint,
	onPick,
}: {
	id: string;
	entry: Entry;
	words: readonly string[];
	active: boolean;
	view: ViewState;
	now: Timestamp;
	onPoint: (key: string) => void;
	onPick: (target: PaletteTarget, split: boolean) => void;
}) {
	const row = useRef<HTMLDivElement>(null);
	const title = useMemo(() => highlight(entry.title, words), [entry, words]);
	const detail = useMemo(() => detailSpans(entry, words), [entry, words]);
	useEffect(() => {
		if (active) row.current?.scrollIntoView?.({ block: "nearest" });
	}, [active]);
	return (
		<div
			ref={row}
			id={id}
			role="option"
			aria-selected={active}
			// A list that scrolls under a still pointer moves nothing.
			onPointerMove={active ? undefined : () => onPoint(entry.key)}
			onClick={(e) => onPick(entry.target, e.altKey || holdsCommand(e))}
			className={cn(
				"cursor-default rounded-[7px] px-2.5 text-[13px]",
				active && "bg-selected shadow-[inset_0_0_0_1px_var(--selected-ring)]"
			)}
		>
			<div className="flex h-8 items-center gap-2.5">
				<span className="grid size-4 shrink-0 place-items-center">
					<Mark target={entry.target} view={view} now={now} />
				</span>
				<span
					className={cn(
						"min-w-0 shrink truncate",
						active ? "text-foreground-strong" : "text-foreground"
					)}
				>
					<Marked spans={title} />
				</span>
				<span className="min-w-12 flex-1 shrink-[2] truncate text-[12px] text-muted-foreground">
					<Marked spans={detail} />
				</span>
				{entry.hint ? (
					<span className="shrink-0 text-[11px] text-muted-foreground">{entry.hint}</span>
				) : null}
			</div>
			{entry.excerpt ? (
				<p className="-mt-1 line-clamp-2 pb-1.5 pl-[26px] text-[12px] leading-[1.45] break-words text-secondary-foreground">
					<Marked spans={entry.excerpt} />
				</p>
			) : null}
		</div>
	);
});

// What the search across conversations still does, and what it couldn't look at.
const conversationNotes = (said: ConversationsState): string[] => {
	const without = (why: NoAnswer) =>
		said.missing
			.filter((one) => one.why === why)
			.map((one) => one.name)
			.join(", ");
	const offline = without("offline");
	const old = without("too_old");
	const failed = without("failed");
	return [
		said.searching && translate("Searching conversations…"),
		said.unread > 0 &&
			translate("Still reading {{count, number}} conversations", { count: said.unread }),
		offline && translate("Not connected, so not searched: {{devices}}", { devices: offline }),
		old && translate("Needs an update to search conversations: {{devices}}", { devices: old }),
		failed && translate("Couldn't search conversations: {{devices}}", { devices: failed }),
		said.leftOut > 0 &&
			translate("{{count, number}} conversations in containers not searched", {
				count: said.leftOut,
			}),
		said.olderLeftOut && translate("The oldest messages aren't searched"),
	].filter((note): note is string => Boolean(note));
};

const Keys = ({ keys, what }: { keys: string; what: string }) => (
	<span className="inline-flex items-center gap-1.5">
		<kbd className="rounded-[4px] border border-input bg-secondary px-1 font-sans text-[11px] text-secondary-foreground">
			{keys}
		</kbd>
		{what}
	</span>
);

const Body = ({
	onPick,
	onAskEditor,
}: {
	onPick: (target: PaletteTarget, split: boolean) => void;
	onAskEditor: (workspace: WorkspaceId, editor: EditorChoice) => void;
}) => {
	const { t } = useI18n();
	const id = useId();
	const services = useServices();
	const view = useSteadyView();
	const now = useNow(CLOCK_MS);
	const current = useUi((s) => s.selectedAgent);
	const [recent] = useState(loadRecent);
	const [text, setText] = useState("");
	// The line the arrows are on, by its key, so it stays the same line when
	// an agent's change moves the list under it.
	const [chosen, setChosen] = useState<string | null>(null);

	const sources = useSources(view, now, onAskEditor);
	const index = useMemo(() => indexPalette(sources), [sources]);
	const query = useMemo(() => readQuery(text), [text]);
	const searching = query.commandsOnly || query.words.length > 0;
	const [conversations] = useState(() =>
		createConversations(services.source, () => searchDevices(services.view.getState().view))
	);
	useEffect(() => () => conversations.stop(), [conversations]);
	const said = useStore(conversations.store);
	const messages = useMemo(() => messageGroup(view, said.hits, now), [view, said.hits, now]);
	const found = useMemo<readonly PaletteGroup<PaletteTarget>[]>(
		() =>
			searching
				? searchPalette(index, query)
				: startGroups(sources, { waiting: needsYou(view, now), recent, current }),
		[searching, index, query, sources, view, now, recent, current]
	);
	const groups = messages ? [...found, messages] : found;
	const notes = conversationNotes(said);
	const lines = groups.flatMap((group) => group.entries);
	const at = Math.max(
		0,
		lines.findIndex((entry) => entry.key === chosen)
	);
	const active = lines[at];
	// Holds on to the first line once it shows, so Enter runs what you read.
	if (active && active.key !== chosen) setChosen(active.key);
	const total = groups.reduce((sum, group) => sum + group.total, 0);
	const lineId = (place: number) => `${id}-line-${place}`;

	const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
		if (e.nativeEvent.isComposing || e.keyCode === 229) return;
		if (e.key === "ArrowDown" || e.key === "ArrowUp") {
			e.preventDefault();
			const step = e.key === "ArrowDown" ? 1 : -1;
			const next = lines[(at + step + lines.length) % lines.length];
			if (next) setChosen(next.key);
		} else if (e.key === "Enter") {
			e.preventDefault();
			if (active && !e.repeat) onPick(active.target, holdsCommand(e));
		}
	};

	const starts = groups.map((_, place) =>
		groups.slice(0, place).reduce((sum, group) => sum + group.entries.length, 0)
	);
	return (
		<>
			<div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-border px-4">
				<Search aria-hidden size={15} strokeWidth={2} className={ICON} />
				<input
					type="text"
					role="combobox"
					aria-label={t(
						"Search agents, conversations, projects, notes, devices, settings and commands"
					)}
					aria-expanded={lines.length > 0}
					aria-controls={`${id}-list`}
					aria-autocomplete="list"
					aria-activedescendant={active ? lineId(at) : undefined}
					placeholder={t("Search, or type > for commands")}
					spellCheck={false}
					autoCorrect="off"
					autoCapitalize="off"
					autoComplete="off"
					value={text}
					onChange={(e) => {
						setText(e.target.value);
						setChosen(null);
						conversations.type(
							readQuery(e.target.value).commandsOnly ? "" : e.target.value
						);
					}}
					onKeyDown={onKeyDown}
					className="h-full min-w-0 flex-1 bg-transparent text-[14px] text-foreground-strong outline-none placeholder:text-muted-foreground"
				/>
			</div>
			<div
				id={`${id}-list`}
				role="listbox"
				aria-label={t("Results")}
				// Focus stays in the field when you click a line.
				onMouseDown={(e) => e.preventDefault()}
				className="min-h-0 flex-1 overflow-y-auto p-1.5 empty:hidden"
			>
				{groups.map((group, place) => (
					<div
						key={group.id}
						role="group"
						aria-labelledby={`${id}-${group.id}`}
						className="not-first:mt-1.5"
					>
						<div className="flex items-baseline justify-between gap-3 px-2.5 pt-1.5 pb-1 text-[11px] text-muted-foreground">
							<span
								id={`${id}-${group.id}`}
								className="font-[650] tracking-[0.04em] uppercase"
							>
								{groupTitle(group.id)}
							</span>
							{group.id === "message" && said.more ? (
								<span className="tabular-nums">
									{t("First {{shown}}, and more match", {
										shown: group.entries.length,
									})}
								</span>
							) : group.total > group.entries.length ? (
								<span className="tabular-nums">
									{t("First {{shown}} of {{total}}", {
										shown: group.entries.length,
										total: group.total,
									})}
								</span>
							) : null}
						</div>
						{group.entries.map((entry, line) => (
							<Line
								key={entry.key}
								id={lineId(starts[place]! + line)}
								entry={entry}
								words={query.words}
								active={entry === active}
								view={view}
								now={now}
								onPoint={setChosen}
								onPick={onPick}
							/>
						))}
					</div>
				))}
			</div>
			{notes.length > 0 ? (
				<p className="shrink-0 px-4 py-1.5 text-[11px] text-muted-foreground">
					{notes.join(" · ")}
				</p>
			) : null}
			{lines.length === 0 && !said.searching ? (
				<p aria-hidden className="px-4 py-8 text-center text-[13px] text-muted-foreground">
					{t("Nothing matches")}
				</p>
			) : null}
			<p role="status" className="sr-only">
				{lines.length === 0
					? said.searching
						? t("Searching conversations…")
						: t("Nothing matches")
					: searching
						? t("{{count, number}} results", { count: total })
						: ""}
			</p>
			<div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-border px-4 py-2 text-[11px] text-muted-foreground">
				<Keys keys={plainHint({ mac: "⏎", other: "Enter" })} what={t("Open")} />
				<Keys
					keys={keyHint({ label: plainHint({ mac: "⏎", other: "Enter" }), code: "" })}
					what={t("Open in split")}
				/>
				<Keys keys=">" what={t("Commands")} />
				<Keys keys="Esc" what={t("Close")} />
			</div>
		</>
	);
};

/** The palette, shown while ⌘K has it open, and the SSH question its editor command may ask. */
export const PaletteHost = () => {
	const { t } = useI18n();
	const services = useServices();
	const open = usePaletteOpen();
	const picked = useRef<(() => void) | null>(null);
	const [asking, setAsking] = useState<{
		readonly workspace: WorkspaceId;
		readonly editor: EditorChoice;
	} | null>(null);
	const askEditor = useCallback(
		(workspace: WorkspaceId, editor: EditorChoice) => setAsking({ workspace, editor }),
		[]
	);
	const pick = useCallback(
		(target: PaletteTarget, split: boolean) => {
			picked.current = () => follow(services, target, split);
			closePalette(services);
		},
		[services]
	);
	useEffect(() => {
		if (open) picked.current = null;
	}, [open]);

	// The pick runs once the palette is gone and focus is back where it was,
	// so a form it opens gives focus back there too, and one that moves
	// focus has the last word.
	const onGone = (shown: boolean) => {
		const run = picked.current;
		picked.current = null;
		if (!shown && run) setTimeout(run, 0);
	};
	return (
		<>
			<Dialog.Root
				open={open}
				onOpenChange={(next) => {
					if (!next) closePalette(services);
				}}
				onOpenChangeComplete={onGone}
			>
				<Dialog.Portal>
					<Dialog.Backdrop className={cn(BACKDROP, "transition-none")} />
					<Dialog.Popup
						aria-label={t("Command palette")}
						finalFocus={() => focusedBefore(services)}
						// The window's shortcuts leave a dialog alone, so the palette
						// closes on its own key.
						onKeyDown={(e) => {
							if (!matches(e.nativeEvent, SHORTCUTS.palette)) return;
							e.preventDefault();
							if (!e.repeat) closePalette(services);
						}}
						style={{ "--dot-surface": "var(--card)" } as CSSProperties}
						className={cn(
							POPUP,
							"flex max-h-[min(560px,76vh)] w-[min(640px,calc(100vw-32px))] flex-col overflow-hidden p-0"
						)}
					>
						<Body onAskEditor={askEditor} onPick={pick} />
					</Dialog.Popup>
				</Dialog.Portal>
			</Dialog.Root>
			{asking ? (
				<OpenInSetup
					workspace={asking.workspace}
					editor={asking.editor}
					onClose={() => setAsking(null)}
					onFail={(text) => showFailure(noticesOf(services), text)}
				/>
			) : null}
		</>
	);
};
