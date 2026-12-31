// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The one input for every agent, Claude or Codex, wherever it runs. It
// sends at once while the agent is idle, queues or steers while a turn
// runs, with Enter doing the one this Mac picked, and queues while a
// prompt waits. Files, quotes, other agents and notes go into the text as
// pills: files by drop, paste, the picker, the `@` menu and a drag out of
// a timeline, agents and notes by the `@` menu or a drag from the
// sidebar. A file dropped or pasted on an answer field in the pane comes
// here as if dropped here, and the focus stays put. An agent on another
// device goes with an excerpt taken when you send, and a note from
// another project with a copy made then. A `#123` stays text
// and shows as a pill once it resolves, and one picked a while ago is
// looked up again when you send.
// A pasted link to a
// pull request or issue goes in as text and becomes its `#123`, or
// `owner/repo#123` for another repo, once the lookup finds it. An agent
// you started in your own terminal gets no composer. On a remote device,
// files upload as they arrive and the message waits for them. The draft
// and its files stay with the agent while the app runs, so closing its pane
// and opening it again keeps what you typed, and this Mac saves the draft
// too, so it comes back after a restart.

import { keep as keepDraft, keptValue, useKept } from "@maxhq/shared/agent-view/kept";
import { useNow } from "@maxhq/shared/lib/clock";
import type { ActionResult } from "@maxhq/shared/data/source";
import {
	type HistoryCaret,
	type HistoryDirection,
	historyEntries,
	type HistoryPosition,
	stepHistory,
} from "@maxhq/shared/composer/history";
import {
	putBefore,
	type Rewound,
	rewoundTo,
	takenBack,
	typedUnder,
} from "@maxhq/shared/composer/rewound";
import type {
	Activity,
	Agent,
	AgentId,
	AttachmentId,
	DeviceId,
	NoteId,
	SendMode,
	SwitchAsk,
	TimelineItem,
	UploadTarget,
} from "@maxhq/shared/bindings";
import { createGitPills, shownItems } from "@maxhq/shared/pills/git-pills";
import {
	type AgentRef,
	excerptIds,
	farAgents,
	farNotes,
	fileKeys,
	fileNumbers,
	fromUserInput,
	type GitItemRef,
	gitKey,
	gitNumbers,
	type GitTarget,
	gitTargetOf,
	hasNote,
	isBlank,
	keyedGitItems,
	markedText,
	type NoteRef,
	type Segment,
	toUserInput,
	trimEnd,
	withExcerpts,
} from "@maxhq/shared/pills/draft";
import { gitlabHosts } from "@maxhq/shared/forge/sign-ins";
import { type GitLink, gitLinkOf, sameRepo } from "@maxhq/shared/pills/git-link";
import { refreshGitItems } from "@maxhq/shared/pills/git-refresh";
import { agentPillOf } from "@maxhq/shared/pills/agent-pill";
import { messageFragment, type SentInput } from "@maxhq/shared/pills/sent";
import type { TriggerKind } from "@maxhq/shared/pills/trigger";
import type { TimelineStore } from "@maxhq/shared/timeline/store";
import { oldCliNote } from "@maxhq/shared/fleet/clis";
import { localSpeed } from "@maxhq/shared/local-models/running";
import { runningLabel, terminalButton } from "@maxhq/shared/terminal/button";
import { supportsTerminals, terminalsOf } from "@maxhq/shared/terminal/select";
import { agentKind, agentKindName } from "@maxhq/shared/status/agent-kind";
import { isPutOff, openActions, waitsOnAction } from "@maxhq/shared/actions/actions";
import { ACTION_CARD_WORDS, openStripText, waitsStripText } from "@maxhq/shared/actions/card";
import { errorText } from "@maxhq/shared/timeline/store";
import { noteCopyName, notePillBlocked, notesReach, shownTitle } from "@maxhq/shared/view/notes";
import { deviceName, linkForDevice, modelsOf, movesOf } from "@maxhq/shared/view/select";
import { canSetEffort } from "@maxhq/shared/agent-view/effort";
import { runningMode } from "@maxhq/shared/agent-view/controls";
import { routeLook } from "@maxhq/shared/agent-view/route";
import { pickEffort, pickModel, queuedModel, switchLook } from "@maxhq/shared/agent-view/switching";
import { sendsVisuals } from "@maxhq/shared/view/visuals";
import { ClipboardCheck, Clock } from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";

import { askForRequest } from "@/agent-view/request";
import { type Services, useServices, useSteadyView, useView } from "@/app/services";
import { AgentCliItems } from "@/clis/cli-lines";
import { openNewAgent } from "@/new-agent/store";
import { agreedSend, pickMode } from "@/settings/auto-consent";
import { useTerminalActions } from "@/terminal";
import { TerminalButton } from "@/terminal/button";

import { agentDrops, draggedAgentsOf, draggedNoteOf } from "./agent-drop";
import {
	anyStaging,
	anyUploading,
	type AttachmentsStore,
	type Chip,
	chipCount,
	chipSummary,
	chipsOf,
	createAttachments,
	type StageContext,
	stagedIds,
} from "./attachments";
import "./composer.css";
import { DropOverlay } from "./drop-overlay";
import { type EditorChange, PromptEditor, type PromptEditorHandle } from "./editor";
import { attachFailure, copyFailure, excerptFailure, type ExcerptFailure } from "./failure";
import { agentCommands, type CommandOffers, commandHint } from "@maxhq/shared/composer/commands";
import {
	COMPACT_INPUT,
	compactOfferText,
	useCompactOffer,
} from "@maxhq/shared/composer/compact-offer";
import { EXCERPT_BUDGET } from "@maxhq/shared/composer/copies";
import { useLeadLine } from "@maxhq/shared/composer/lead-line";
import { isOver, timelineFileOf } from "./file-drop";
import { agentGitFinder, GitPillPreview, useGitHover } from "./git-pills";
import { ImageNote } from "./image-note";
import { useComposerNative } from "./native";
import { DICTATES } from "@/speech/keys";
import { MicButton } from "@/speech/mic-button";
import { speechOf } from "@/speech/store";
import { useDictating, useEditorTarget } from "@/speech/use-target";
import { namesAround } from "@maxhq/shared/speech/names";
import { copyOf, filePills, fragmentOf, newOrigin, type Placing, placeFragment } from "./fragment";
import { useIntake } from "./intake";
import { useOutputFill } from "./output-pill";
import { useHeldOutputs } from "./held-pills";
import { useSessionFill, useSessionPills } from "./session-pill";
import { usePaneFiles } from "./pane-files";
import { OfferButton, OfferLine } from "./offer-line";
import { EffortPicker } from "./effort-picker";
import { type Attached, AttachButton, FooterRow, SendButtons, type Sends } from "./footer";
import { LeadLine } from "./lead-line";
import { localMenu } from "./local-menu";
import { LocalSpeed } from "./local-speed";
import { editsList } from "@/settings/agent-priority-list";

import { ModelPicker, PermissionPicker } from "./pickers";
import { usePillMenu } from "./pill-menu";
import { PILL_CLOCK_MS, PillsContext, type PillsContextValue } from "./pill-nodes";
import { type ControlAnswer, ControlConfirm } from "./control-confirm";
import { usePermissionList } from "@/agent-tools/queries";
import { takesAgentAccess } from "@maxhq/shared/agent-access/grant";
import {
	type ControlAsk,
	controlPlan,
	giveControl,
	pillAccess,
	sentLevels,
} from "@maxhq/shared/agent-access/pill-level";
import { QueuedList } from "./queued";
import { SwitchPill } from "./switch-pill";
import { quoteOfDrag, visualOfDrag } from "./quote-drop";
import { quoteInbox } from "@maxhq/shared/pills/quote-inbox";
import { releasedFiles } from "./retained";
import { draftsOf } from "./saved-drafts";
import { useShellMode } from "./shell-mode";
import { useStopKey } from "./stop-key";
import { SuggestionOffer, useSuggestion } from "./suggestion";
import { useTypingPrefs } from "./typing-prefs";
import {
	attempt,
	canStop,
	type ComposerAction,
	failureOf,
	nowMode,
	placeholderFor,
	type QueuedMessage,
	sendModeFor,
	sendingActivity,
	turnOf,
	waitingMessages,
} from "@maxhq/shared/composer/send";
import { UploadStrip } from "./upload-strip";
import { t as translate, useI18n } from "@maxhq/shared/i18n";

/** What the agent view hands the composer. */
export type ComposerProps = {
	/** The agent the composer sends to. */
	readonly agent: AgentId;
	/** The device the agent runs on, where attachments stage. */
	readonly device: DeviceId;
	/** The agent's messages that wait for the turn to end. Anything else in it is skipped. */
	readonly queued: readonly TimelineItem[];
	/** The agent's timeline, where Up and Down find the messages you sent. */
	readonly timeline: TimelineStore;
	/**
	 * What takes file and agent drops, such as the agent's whole pane. Null
	 * waits for it to mount. Left out, the composer's own box takes them.
	 * ⌘. stops the turn while focus is anywhere in it.
	 */
	readonly dropTarget?: Element | null;
	/** Hears when a send starts and ends, so the pane stays mounted till it's done. */
	readonly onSending?: (sending: boolean) => void;
};

/** A message that went to the agent, as the draft model reads one. */
const inputOf = (message: SentInput) => ({
	text: message.text,
	attachments: message.attachments.map((ref) => ref.id),
	...(message.refs && message.refs.length > 0 ? { refs: [...message.refs] } : {}),
});

const EMPTY_CHANGE: EditorChange = { text: "", segments: [], caret: 0, held: new Set() };

/** Where an agent's draft is kept, and the files its pills stand for. */
const draftKey = (agent: AgentId) => `draft:${agent}`;
const draftFilesKey = (agent: AgentId) => `draft-files:${agent}`;

/** The draft files a mounted composer holds. */
const holding = new WeakSet<AttachmentsStore>();

/** Frees draft files no one can reach anymore, revoking their image previews. */
const dropFiles = (files: AttachmentsStore) => {
	if (!holding.has(files)) files.getState().clear();
};

/** Where a walk through an agent's earlier messages is kept, with the draft it put aside. */
const walkKey = (agent: AgentId) => `history:${agent}`;

/** Where the box as your last "Edit from here" left it is kept, for an undo. */
const rewoundKey = (agent: AgentId) => `rewound:${agent}`;

/** Every word that opens a menu, as the composer's text box has them all. */
const ALL_TRIGGERS: readonly TriggerKind[] = ["path", "git-item", "skill", "command"];

/** The words a shell command opens a menu for, where `/` starts a path, not a command. */
const SHELL_TRIGGERS: readonly TriggerKind[] = ["path", "git-item", "skill"];

/** The footer pickers a slash command can open. */
type Opened = "model" | "effort" | "permission";

/** An agent's excerpt a send took: its chip, or why it couldn't be taken. */
type Excerpt = { readonly key: string } | { readonly error: string | null };

/**
 * What a link to a pull request or issue becomes: its `#123` when it's in
 * the agent's repo, which the `#` lookup finds it in, and `owner/repo#123`
 * when it's in another. Null when neither lookup finds it.
 */
const linkedItem = async (
	services: Pick<Services, "source" | "view">,
	agent: AgentId,
	link: GitLink
): Promise<{ readonly text: string; readonly key: string; readonly item: GitItemRef } | null> => {
	const own = await services.source.findGitItems(agent, String(link.number)).catch(() => null);
	const target: GitTarget =
		own?.repo != null && sameRepo(own.repo, link.repo)
			? { repo: null, number: link.number }
			: link;
	const item =
		target.repo === null
			? own?.items.find((each) => each.number === link.number)
			: await agentGitFinder(services, agent)(target);
	if (!item) return null;
	const named = target.repo === null ? target : { repo: item.repo, number: item.number };
	return {
		text: `${named.repo === null ? "" : named.repo}#${named.number}`,
		key: gitKey(named),
		item,
	};
};

/** The composer for one agent, or nothing for an agent MaxHQ doesn't hold. */
export const Composer = ({
	agent,
	device,
	queued,
	timeline,
	dropTarget,
	onSending,
}: ComposerProps) => {
	useI18n();
	const record = useView((state) => state.view.tables.agent.get(agent));
	if (!record || record.control === "observed") return null;
	return (
		<ComposerBody
			key={agent}
			agent={record}
			device={device}
			queued={queued}
			timeline={timeline}
			dropTarget={dropTarget}
			onSending={onSending}
		/>
	);
};

/**
 * The strip over the composer while an action waits on you: what it means
 * for a message, and a way to its card.
 */
const ActionStrip = ({ text, onGo }: { text: string; onGo: () => void }) => {
	useI18n();
	return (
		<div
			data-action-strip=""
			className="flex h-[30px] items-center gap-2 border-b border-secondary px-3 text-[11.5px] text-muted-foreground"
		>
			<ClipboardCheck
				aria-hidden
				className="size-3 shrink-0 text-prompt-action"
				strokeWidth={2.2}
			/>
			<button
				type="button"
				className="shrink-0 cursor-pointer rounded-[4px] font-medium text-prompt-action-text outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
				onClick={onGo}
			>
				{ACTION_CARD_WORDS.goTo}
			</button>
			<span className="truncate">{text}</span>
		</div>
	);
};

// What `pending` calls the agent's queued switch, beside the messages' IDs.
const SWITCHING = "switch";

const ComposerBody = ({
	agent,
	device,
	queued,
	timeline,
	dropTarget,
	onSending,
}: {
	agent: Agent;
	device: DeviceId;
	queued: readonly TimelineItem[];
	timeline: TimelineStore;
	dropTarget: Element | null | undefined;
	onSending: ((sending: boolean) => void) | undefined;
}) => {
	const { language } = useI18n();
	const services = useServices();
	const { source } = services;
	const terminalActions = useTerminalActions();
	const native = useComposerNative();
	const paneFiles = usePaneFiles();
	const view = useSteadyView();
	const account = agent.account ? view.tables.account.get(agent.account) : undefined;
	const kind = agentKind(agent, view.tables.account);
	const where = deviceName(view, device);
	// An agent that only waits on an action you do isn't in a turn, so a
	// message goes in at once and the action stays open.
	const onAction = waitsOnAction(view, agent);
	const activity: Activity = onAction ? { state: "idle" } : agent.activity;
	const turn = turnOf(activity);
	const sendTurn = turnOf(sendingActivity(agent, activity));
	const { busySend } = useTypingPrefs();
	const link = linkForDevice(view, device);
	const remote = link !== undefined && link.route.type !== "local";
	const linkDown = remote && link.state.state !== "connected";
	const now = useNow(PILL_CLOCK_MS);
	const actions = openActions(view, agent.id).filter((event) => !isPutOff(event, now));

	const [attachments] = useState(
		() =>
			keptValue<AttachmentsStore | null>(draftFilesKey(agent.id), null) ?? createAttachments()
	);
	const chips = useStore(attachments, (state) => state.chips);
	const samples = useStore(attachments, (state) => state.samples);
	const [gitPills] = useState(() => createGitPills(agentGitFinder(services, agent.id)));
	const hover = useGitHover();
	/** Names this composer in a copied draft, so a paste here reuses its files. */
	const [origin] = useState(newOrigin);
	/** Set when Cancel upload stops a send that waits for the files. */
	const canceled = useRef(false);
	/** The excerpts a send readies, which no pill holds but which stay until it ends. */
	const excerpting = useRef(new Set<string>());
	const [excerptKeys, setExcerptKeys] = useState<readonly string[]>([]);
	const editor = useRef<PromptEditorHandle>(null);
	const box = useRef<HTMLDivElement>(null);
	/** What the send you pressed while dictating does, once the words are in. */
	const spokenMode = useRef<SendMode | null>(null);
	const spoken = useEditorTarget(() => editor.current?.view() ?? null, {
		names: () => {
			const { items, order } = timeline.getState();
			return namesAround(
				services.view.getState().view,
				agent,
				order.flatMap((id) => items.get(id) ?? [])
			);
		},
		send: () => {
			const mode = spokenMode.current ?? sendModeFor(sendTurn, busySend, false);
			spokenMode.current = null;
			void send(mode);
		},
	});
	const dictating = useDictating(spoken);
	const target: UploadTarget | null = remote ? { type: "agent", agent: agent.id } : null;
	const context: StageContext = { source, device, native, target, agent: agent.id };
	const placing: Placing = { attachments, gitPills, context, origin };
	const [draft, setDraft] = useKept<EditorChange>(draftKey(agent.id), EMPTY_CHANGE);
	/** What the box opens with: the draft kept while the app runs, or the one this Mac saved. */
	const [initial] = useState((): readonly Segment[] => {
		if (draft !== EMPTY_CHANGE) return draft.segments;
		const saved = draftsOf(services).get(agent.id);
		return saved ? placeFragment(saved, placing) : [];
	});
	const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
	const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
	const [error, setError] = useState<string | null>(null);
	const shell = useShellMode({
		agent: agent.id,
		device,
		timeline,
		editor,
		box,
		onError: setError,
	});
	const fillOutputs = useOutputFill(timeline);
	useHeldOutputs(agent.id, draft.segments, editor);
	const fillSessions = useSessionFill(timeline);
	useSessionPills(agent.id, timeline, draft.segments, editor, where);
	const [waitingForFiles, setWaitingForFiles] = useState(false);
	const [sending, setSending] = useState(false);
	/** Every device's grants, for what the agent pills can give this agent. */
	const permissions = usePermissionList();
	/** The confirm a send's Control pills opened, while it waits on you. */
	const [confirming, setConfirming] = useState<{
		readonly asks: readonly ControlAsk[];
		readonly answer: (answer: ControlAnswer) => void;
	} | null>(null);
	useEffect(() => {
		if (!sending || !onSending) return;
		onSending(true);
		return () => onSending(false);
	}, [sending, onSending]);
	const [over, setOver] = useState(false);
	// The dragged agents over it, past its own agent.
	const [agentOver, setAgentOver] = useState<readonly Agent[] | null>(null);
	// The dragged note over it.
	const [noteOver, setNoteOver] = useState<NoteRef | null>(null);
	const [quoteOver, setQuoteOver] = useState(false);
	const intake = useIntake({
		...placing,
		editor,
		onError: setError,
		onLink: (text) => pasteLink(text),
	});

	/** What says that a sub-agent's messages go to its lead, which takes them. */
	const { line: leadLine, onSent } = useLeadLine(services.view, agent);
	const recipient = leadLine?.lead.title ?? agent.title;

	const waiting = useMemo(() => waitingMessages(queued, hidden), [queued, hidden]);
	/** The agent's own project, whose notes it reads itself rather than as copies. */
	const ownProject = view.tables.workspace.get(agent.workspace)?.project ?? null;
	/** Why this agent's maxd can't take note pills, or null when it can. */
	const notesBlocked = notePillBlocked(view, device);
	const placed = useMemo(() => chipsOf(chips, fileKeys(draft.segments)), [chips, draft.segments]);
	/** What a send waits on: the placed files, and the excerpts it readies. */
	const outgoing = useMemo(
		() => [...placed, ...chipsOf(chips, excerptKeys)],
		[chips, excerptKeys, placed]
	);

	useEffect(() => () => gitPills.getState().dispose(), [gitPills]);
	useEffect(() => {
		holding.add(attachments);
		return () => void holding.delete(attachments);
	}, [attachments]);

	/** The agent as a pill, on the device its workspace is on. */
	const agentRef = (other: Agent): AgentRef =>
		agentPillOf(services.view.getState().view, other, device);

	useEffect(() => {
		const element = dropTarget === undefined ? box.current : dropTarget;
		if (!element) return;
		const files = native.registerDropTarget(element, {
			onDrop: (paths) => intake.dropPaths(paths),
			onHover: (on) => {
				setOver(on);
				if (!on) setQuoteOver(false);
			},
			// A pane takes files anywhere. A drag out of a timeline, which may be
			// the pane's own, it takes only over the box, but a quote from another
			// agent anywhere.
			takesPageDrag: (drag, at) => {
				const quote = quoteOfDrag(drag);
				const visual = visualOfDrag(drag) !== null;
				const own = quote === null || quote.agent === agent.id;
				const takes =
					(visual || quote !== null || timelineFileOf(drag) !== null) &&
					(visual || !own || element === box.current || isOver(box.current, at));
				if (takes) setQuoteOver(quote !== null);
				return takes;
			},
			onPageDrop: (drag) => {
				const visual = visualOfDrag(drag);
				if (visual !== null) {
					intake.dropVisual(visual);
					return;
				}
				const quote = quoteOfDrag(drag);
				if (quote !== null) {
					editor.current?.dropSegments([{ type: "pill", pill: quote }]);
					return;
				}
				const file = timelineFileOf(drag);
				if (file !== null) intake.dropTimelineFile(file);
			},
		});
		const others = (dragged: readonly Agent[]) => dragged.filter((a) => a.id !== agent.id);
		const agents = agentDrops.register(element, {
			accepts: (dragged) => {
				const carried = draggedAgentsOf(dragged);
				return carried === null || others(carried).length > 0;
			},
			onHover: (dragged) => {
				const carried = dragged && draggedAgentsOf(dragged);
				setAgentOver(carried && others(carried));
				setNoteOver(dragged && draggedNoteOf(dragged));
			},
			onDrop: (dragged) => {
				const note = draggedNoteOf(dragged);
				if (note !== null) {
					// A maxd too old for note pills says so, and the note stays out.
					const blocked = notePillBlocked(services.view.getState().view, device);
					if (blocked !== null) setError(blocked);
					else editor.current?.dropSegments([{ type: "pill", pill: note }]);
					return;
				}
				editor.current?.dropSegments(
					others(draggedAgentsOf(dragged) ?? []).map((other) => ({
						type: "pill",
						pill: agentRef(other),
					}))
				);
			},
		});
		return () => {
			files();
			agents();
		};
		// The pill reads the agent's workspace when it lands, so it needs no
		// update, and these make the context the files stage with.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [agent.id, attachments, device, dropTarget, native, remote, source]);

	/**
	 * What you typed yourself: the box, or the draft a walk through earlier
	 * messages put aside while it shows one.
	 */
	const typedIn = (segments: readonly Segment[]): readonly Segment[] => {
		const walk = keptValue<HistoryPosition | null>(walkKey(agent.id), null);
		return walk !== null && markedText(segments) === walk.recalled ? walk.draft : segments;
	};

	/** Saves the draft on this Mac for the next run. */
	const saveDraft = (segments: readonly Segment[]) =>
		draftsOf(services).save(agent.id, fragmentOf(typedIn(segments), placing));

	// A file that stages after the last key is saved with its staged copy.
	useEffect(() => {
		let staged = stagedIds(attachments.getState().chips).join();
		return attachments.subscribe(({ chips }) => {
			const now = stagedIds(chips).join();
			if (now === staged) return;
			staged = now;
			const segments = editor.current?.segments();
			if (segments) saveDraft(segments);
		});
		// The save reads the walk and the pills as they are then.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [agent.id, attachments, device]);

	const changed = (change: EditorChange) => {
		setDraft(change);
		saveDraft(change.segments);
		keepDraft(draftFilesKey(agent.id), attachments, dropFiles);
		const store = attachments.getState();
		// The draft a walk through earlier messages put aside keeps its files for Down.
		const aside = keptValue<HistoryPosition | null>(walkKey(agent.id), null)?.draft ?? [];
		for (const key of releasedFiles({
			keys: store.chips.flatMap((chip) =>
				excerpting.current.has(chip.key) ? [] : [chip.key]
			),
			placed: new Set([...fileKeys(change.segments), ...fileKeys(aside)]),
			held: change.held,
		}))
			store.remove(key);
		gitPills.getState().want(gitNumbers(change.text));
	};

	const hide = (id: string, gone: boolean) =>
		setHidden((current) => {
			const next = new Set(current);
			if (gone) next.add(id);
			else next.delete(id);
			return next;
		});

	const mark = (id: string, busy: boolean) =>
		setPending((current) => {
			const next = new Set(current);
			if (busy) next.add(id);
			else next.delete(id);
			return next;
		});

	/** Runs an action and shows why it failed, if it did. Returns whether it went through. */
	const run = async (
		what: ComposerAction,
		action: () => Promise<ActionResult>
	): Promise<boolean> => {
		const failure = failureOf(await attempt(action), what);
		setError(failure);
		return failure === null;
	};

	const compaction = useCompactOffer(services.view, agent, timeline);
	const [compacting, setCompacting] = useState(false);
	/** Compacts the conversation, and leaves your draft in the box for after it. */
	const compact = async () => {
		setCompacting(true);
		editor.current?.focus();
		if (await run("compact", () => source.sendInput(agent.id, COMPACT_INPUT, "queue")))
			compaction.close();
		setCompacting(false);
	};

	/** The files the text names now. */
	const placedNow = (segments: readonly Segment[]): Chip[] =>
		chipsOf(attachments.getState().chips, fileKeys(segments));

	/**
	 * Takes each Markdown file a send copies, such as an agent's excerpt or
	 * a note from another project, and readies it on this agent's device, the
	 * way a pasted file goes. Resolves once each has staged or failed.
	 */
	const takeCopies = async <K,>(
		jobs: readonly (readonly [K, () => Promise<{ name: string; text: string }>])[]
	): Promise<[K, Excerpt][]> => {
		const taken = await Promise.all(
			jobs.map(async ([id, take]): Promise<[K, Excerpt]> => {
				try {
					const copy = await take();
					if (canceled.current) return [id, { error: null }];
					const key = attachments
						.getState()
						.addBytes(
							context,
							copy.name,
							"text/markdown",
							new TextEncoder().encode(copy.text)
						);
					excerpting.current.add(key);
					setExcerptKeys([...excerpting.current]);
					return [id, { key }];
				} catch (error) {
					return [id, { error: error instanceof Error ? error.message : String(error) }];
				}
			})
		);
		const keys = taken.flatMap(([, excerpt]) => ("key" in excerpt ? [excerpt.key] : []));
		await attachments.getState().settled(keys);
		return taken;
	};

	/** Each agent's excerpt, taken on its own device. */
	const takeExcerpts = (refs: readonly AgentRef[]) =>
		takeCopies(
			refs.map(
				(ref) => [ref.agent, () => source.excerptAgent(ref.agent, EXCERPT_BUDGET)] as const
			)
		);

	/** Each note from another project, read where the app reads notes. */
	const takeNotes = (refs: readonly NoteRef[]) =>
		takeCopies(
			refs.map(
				(ref) =>
					[
						ref.note,
						async () => {
							const reach = notesReach(services.view.getState().view, ref.project);
							if (reach.device === null) throw new Error(reach.why ?? "");
							const read = await source.readNote(
								reach.device,
								ref.project,
								ref.note,
								null
							);
							if (read.status === "error") throw new Error(errorText(read.error));
							if (read.data.deleted) throw new Error(translate("It was deleted."));
							return { name: noteCopyName(read.data.title), text: read.data.body };
						},
					] as const
			)
		);

	/** The copy each pill goes with, or why one isn't ready. */
	const readyCopies = <K,>(
		wanted: readonly { readonly id: K; readonly title: string }[],
		copies: ReadonlyMap<K, Excerpt>
	) => {
		const { chips } = attachments.getState();
		const ready = new Map<K, AttachmentId>();
		const unready: ExcerptFailure[] = [];
		for (const { id, title } of wanted) {
			const copy = copies.get(id);
			const chip = copy && "key" in copy ? chipsOf(chips, [copy.key])[0] : undefined;
			if (chip?.state === "staged" && chip.ref) ready.set(id, chip.ref.id);
			else
				unready.push({
					title,
					error: copy && "error" in copy ? copy.error : (chip?.error ?? null),
				});
		}
		return { ready, unready };
	};

	/**
	 * Asks before the draft's Control pills give this agent control it
	 * doesn't hold yet. Says which agents the message may give Control and
	 * which of them to grant first, or null when you keep editing.
	 */
	const confirmControl = async (segments: readonly Segment[]) => {
		const plan = controlPlan(
			services.view.getState().view,
			permissions,
			{ agent: agent.id, device, lets: true },
			segments,
			language
		);
		if (plan.asks.length === 0)
			return { allowed: plan.held, grants: [], until: "revoked" as const };
		const answer = await new Promise<ControlAnswer>((resolve) =>
			setConfirming({ asks: plan.asks, answer: resolve })
		);
		setConfirming(null);
		editor.current?.focus();
		if (answer.type === "keep") return null;
		if (answer.type === "read")
			return { allowed: plan.held, grants: [], until: "revoked" as const };
		const grants = plan.asks.filter((ask) => answer.agents.has(ask.ref.agent));
		return {
			allowed: new Set([...plan.held, ...grants.map((ask) => ask.ref.agent)]),
			grants,
			until: answer.until,
		};
	};

	const send = async (mode: SendMode) => {
		if (sending || turn === "offline" || !editor.current) return;
		// What you're still saying goes in first, and then it all goes.
		if (speechOf(services).dictation.finishAndSend(spoken)) {
			spokenMode.current = mode;
			return;
		}
		if (isBlank({ segments: editor.current.segments(), gitItems: [] })) return;
		// A maxd too old for note pills would drop them, so the message waits.
		const blocked = notePillBlocked(services.view.getState().view, device);
		if (blocked !== null && hasNote(editor.current.segments())) {
			setError(blocked);
			return;
		}
		setError(null);
		setSending(true);
		canceled.current = false;
		const excerpts = new Map<AgentId, Excerpt>();
		const noteCopies = new Map<NoteId, Excerpt>();
		// Notes from another project go as copies; with no project, every note does.
		const farOf = (segments: readonly Segment[]) => farNotes(segments, ownProject ?? "");
		try {
			// An Auto you didn't pick, as the device's default, asks first.
			const agreed = await agreedSend(services, agent);
			if (!agreed.go) {
				setError(agreed.failure);
				return;
			}
			// A Control pill this agent doesn't hold yet asks now, while your
			// words are in front of you. The grant goes just before the message.
			const control = await confirmControl(editor.current.segments());
			if (control === null || !editor.current) return;
			// Files placed while others got ready wait their turn too, and so
			// does an agent on another device, whose excerpt is taken now, and
			// a note from another project, which is copied now.
			let segments = editor.current.segments();
			for (;;) {
				const wanted = farAgents(segments, device).filter(
					(ref) => !excerpts.has(ref.agent)
				);
				const notes = farOf(segments).filter((ref) => !noteCopies.has(ref.note));
				if (!anyStaging(placedNow(segments)) && wanted.length === 0 && notes.length === 0)
					break;
				setWaitingForFiles(true);
				const [, taken, copied] = await Promise.all([
					attachments.getState().settled(fileKeys(segments)),
					takeExcerpts(wanted),
					takeNotes(notes),
				]);
				for (const [id, excerpt] of taken) excerpts.set(id, excerpt);
				for (const [id, copy] of copied) noteCopies.set(id, copy);
				setWaitingForFiles(false);
				if (canceled.current || !editor.current) return;
				segments = editor.current.segments();
			}
			const files = placedNow(segments);
			const failed = files.filter((chip) => chip.state === "failed");
			if (failed.length > 0) {
				setError(attachFailure(failed));
				return;
			}
			const { ready, unready } = readyCopies(
				farAgents(segments, device).map((ref) => ({ id: ref.agent, title: ref.title })),
				excerpts
			);
			if (unready.length > 0) {
				setError(excerptFailure(unready));
				return;
			}
			const notesReady = readyCopies(
				farOf(segments).map((ref) => ({ id: ref.note, title: shownTitle(ref.title) })),
				noteCopies
			);
			if (notesReady.unready.length > 0) {
				setError(copyFailure(notesReady.unready));
				return;
			}
			if (isBlank({ segments, gitItems: [] })) return;
			const ids = new Map(files.map((chip) => [chip.key, chip.ref?.id ?? null]));
			const text = markedText(segments);
			// A pull request or issue picked a while ago goes out as it is now.
			const shown = shownItems(gitPills.getState(), text);
			const find = agentGitFinder(services, agent.id);
			const gitItems = await refreshGitItems(
				shown,
				(item) => find(gitTargetOf(text, item)),
				Date.now()
			);
			if (!editor.current) return;
			gitPills.getState().seed(
				keyedGitItems(
					text,
					gitItems.filter((item, index) => item !== shown[index])
				)
			);
			// The control you confirmed goes first, so the message can use it.
			// A refusal keeps the draft and says why.
			const refused = await giveControl(
				source,
				services.view.getState().view,
				agent.id,
				device,
				control.grants,
				control.until
			);
			if (refused !== null) {
				setError(refused);
				return;
			}
			// Each agent pill names its level, and Control only where it holds.
			// A maxd from before levels gets its pills as they were.
			const leveled = takesAgentAccess(services.view.getState().view, device)
				? sentLevels(segments, language, control.allowed)
				: segments;
			// The space after a last pill doesn't go out.
			const input = withExcerpts(
				toUserInput(
					{ segments: fillSessions(fillOutputs(trimEnd(leveled))), gitItems },
					(key): AttachmentId | null => ids.get(key) ?? null,
					// An older maxd gets a visual as its page's file.
					{ visuals: sendsVisuals(services.view.getState().view, device) }
				),
				ready,
				notesReady.ready
			);
			const sent = await run(mode === "steer" ? "steer" : "send", () =>
				source.sendInput(agent.id, input, mode)
			);
			if (!sent) return;
			if (agreed.failure) setError(agreed.failure);
			// A message brought back with Up goes out like any other, and the walk
			// ends. So does one from a rewind, which can't be undone anymore.
			keepDraft(walkKey(agent.id), null);
			keepDraft(rewoundKey(agent.id), null);
			if (!editor.current) {
				// The pane closed while it sent, so the draft it kept went out.
				if (keptValue(draftKey(agent.id), EMPTY_CHANGE).text === text) {
					setDraft(EMPTY_CHANGE);
					draftsOf(services).drop([agent.id]);
					for (const chip of files) attachments.getState().remove(chip.key);
				}
				return;
			}
			onSent();
			if (editor.current.text() === text) {
				editor.current.reset();
				return;
			}
			// Typed on while it sent, so keep the new words and drop what went.
			const keys = new Set(files.map((chip) => chip.key));
			editor.current.removeFiles(keys);
			for (const key of keys) attachments.getState().remove(key);
		} finally {
			// An excerpt is only for this send, whether it went or not.
			const store = attachments.getState();
			for (const key of excerpting.current) store.remove(key);
			excerpting.current.clear();
			setExcerptKeys([]);
			setWaitingForFiles(false);
			setSending(false);
		}
	};

	const stop = () => void run("stop", () => source.interrupt(agent.id));
	useStopKey(dropTarget ?? null, canStop(turn) ? stop : null);

	/** Stops every upload, and the send that waits for them, so the words stay. */
	const cancelUploads = () => {
		canceled.current = true;
		const store = attachments.getState();
		const uploading = store.chips.filter((chip) => chip.state === "uploading");
		store.cancelUploads();
		editor.current?.removeFiles(new Set(uploading.map((chip) => chip.key)));
		editor.current?.focus();
	};

	const retryUploads = () => {
		const store = attachments.getState();
		for (const chip of placed)
			if (chip.state === "failed" && chip.retryable) store.retry(chip.key);
	};

	const remove = async (message: QueuedMessage) => {
		mark(message.id, true);
		if (await run("unqueue", () => source.cancelQueued(agent.id, message.id)))
			hide(message.id, true);
		mark(message.id, false);
	};

	/**
	 * Puts a message that went to the agent back in the box, before what you
	 * typed. Its files are still in the agent's folder.
	 */
	const restore = (message: SentInput, typed?: readonly Segment[]) => {
		const box = editor.current;
		if (!box) return;
		const excerpts = excerptIds(message.refs);
		const files = message.attachments.filter((ref) => !excerpts.has(ref.id));
		const keys = attachments.getState().restore(files);
		const keyOf = new Map(files.map((ref, index) => [ref.id, keys[index]]));
		const restored = fromUserInput(inputOf(message), (id) => keyOf.get(id) ?? id);
		gitPills.getState().seed(keyedGitItems(markedText(restored.segments), restored.gitItems));
		box.setSegments(putBefore(restored.segments, typed ?? box.segments()));
	};

	/** Puts the message you took the agent back to in the box, and keeps what an undo needs. */
	const putRewound = (message: SentInput) => {
		const box = editor.current;
		if (!box) return;
		shell.leave();
		// Only what you typed stays with it, not a message Up brought back or
		// one the last rewind did.
		const before = typedIn(box.segments());
		const last = keptValue<Rewound | null>(rewoundKey(agent.id), null);
		keepDraft(walkKey(agent.id), null);
		restore(message, typedUnder(last, before));
		keepDraft(rewoundKey(agent.id), rewoundTo(last, before, box.segments()));
		// A word the message ends with opens no menu.
		pillMenu.shutAt(box.text());
	};

	/** Takes that message out again once the rewind is undone, unless you changed the box since. */
	const takeRewound = () => {
		const box = editor.current;
		const rewound = keptValue<Rewound | null>(rewoundKey(agent.id), null);
		const before = box && takenBack(rewound, box.segments());
		keepDraft(rewoundKey(agent.id), before ? (rewound?.earlier ?? null) : null);
		if (box && before) box.setSegments(before);
	};

	const edit = async (message: QueuedMessage) => {
		hide(message.id, true);
		const taken = await run("unqueue", () => source.cancelQueued(agent.id, message.id));
		if (!taken) {
			hide(message.id, false);
			return;
		}
		restore(message);
	};

	/** Steers a queued message into the turn, or sends it now past the prompts that wait. */
	const steerNow = async (message: QueuedMessage) => {
		const mode = nowMode(sendTurn);
		if (mode === null) return;
		const action = mode === "steer" ? "steer" : "send";
		mark(message.id, true);
		const taken = await run(action, () => source.cancelQueued(agent.id, message.id));
		if (taken) {
			hide(message.id, true);
			const steered = await run(action, () =>
				source.sendInput(agent.id, inputOf(message), mode)
			);
			// Keep the words, since the queue no longer has them.
			if (!steered) restore(message);
		}
		mark(message.id, false);
	};

	/** Starts the messages that wait for memory now, ahead of the line. */
	const startNow = async (message: QueuedMessage) => {
		mark(message.id, true);
		await run("start", () => source.startNow(agent.id));
		mark(message.id, false);
	};

	const switching = switchLook(view, agent);
	/** Makes the agent's queued switch now, or takes it back. */
	const onSwitch = async (ask: SwitchAsk) => {
		mark(SWITCHING, true);
		await run("switch", () => source.switchAgent(agent.id, ask));
		mark(SWITCHING, false);
	};

	const recall = (): boolean => {
		const last = waiting.at(-1);
		if (!last) return false;
		void edit(last);
		return true;
	};

	/**
	 * Up and Down. Up in an empty box takes back the last queued message.
	 * With nothing queued, they walk through the messages you sent, as
	 * history.ts tells, and each comes back with its pills.
	 */
	const historyKey = (direction: HistoryDirection, caret: HistoryCaret): boolean => {
		const box = editor.current;
		if (!box) return false;
		const text = box.text();
		if (direction === "backward" && text === "" && waiting.length > 0) return recall();
		const key = walkKey(agent.id);
		const step = stepHistory({
			direction,
			entries: () => historyEntries(timeline.getState()),
			position: keptValue<HistoryPosition | null>(key, null),
			text,
			segments: box.segments(),
			caret,
			queued: waiting.length > 0,
		});
		if (!step) return false;
		if (step.type === "draft") {
			keepDraft(key, null);
			box.setSegments(step.draft);
		} else {
			const { entry, draft } = step;
			const position = { entryId: entry.id, prompt: entry.prompt, recalled: "", draft };
			// Kept before the message goes in, so the draft's files stay.
			keepDraft(key, position);
			const place = { agent: agent.id, device };
			box.setSegments(placeFragment(messageFragment(entry.message, place), placing));
			keepDraft(key, { ...position, recalled: box.text() });
			saveDraft(box.segments());
		}
		// A word the step left at the caret opens no menu.
		pillMenu.shutAt(box.text());
		return true;
	};

	/**
	 * Types a paste that's a link to a pull request or issue and nothing
	 * else, and puts the item's `#123` in its place once the lookup finds
	 * it, if the link is still there as pasted. Returns whether it took the
	 * paste.
	 */
	const pasteLink = (text: string): boolean => {
		const link = gitLinkOf(text, gitlabHosts(services.view.getState().view));
		const box = editor.current;
		if (!link || !box) return false;
		const id = box.insertLink(text.trim());
		if (id === null) return true;
		linkedItem(services, agent.id, link).then(
			(found) => {
				const swapped = editor.current?.swapLink(id, found?.text ?? null) ?? false;
				if (found && swapped) gitPills.getState().seed(new Map([[found.key, found.item]]));
			},
			() => editor.current?.swapLink(id, null)
		);
		return true;
	};

	// Files dropped or pasted on an answer field in the pane go in as they
	// would here, where a drop goes, while the focus stays in that field.
	const handedIn = useRef(intake.handIn);
	useLayoutEffect(() => {
		handedIn.current = intake.handIn;
	});
	useEffect(() => paneFiles?.take((file) => handedIn.current(file)), [paneFiles]);

	const models = modelsOf(view, account);
	const moves = movesOf(view, agent);
	const effortShows = canSetEffort(view, agent, device, models);
	// The commands the agent's CLI offers, and the footer pickers its own
	// `/model`, `/effort` and `/permissions` open in their place, so MaxHQ
	// and the CLI keep the same setting.
	const commands = useMemo(() => agentCommands(view, agent.id), [view, agent.id]);
	// A sub-agent runs as its lead does, so its pane has nothing to pick.
	const picks = agent.parent === null;
	const offersModel = picks && account !== undefined && (models.length > 0 || moves.length > 0);
	const offersPermission = picks && agent.permission != null;
	// Kept as one object while the answers stay, so the menu isn't worked out anew each render.
	const offers = useMemo(
		(): CommandOffers => ({
			model: offersModel,
			effort: effortShows,
			permission: offersPermission,
			newAgent: true,
		}),
		[offersModel, effortShows, offersPermission]
	);
	const [opened, setOpened] = useState<Opened | null>(null);
	const opens = (picker: Opened) => ({
		open: opened === picker,
		onOpenChange: (open: boolean) =>
			setOpened((now) => (open ? picker : now === picker ? null : now)),
	});
	const hint =
		shell.mode === "message" && commands.commands
			? commandHint(draft.text, commands.commands)
			: null;

	// The menu for the word at the caret, unless Escape closed it.
	const pillMenu = usePillMenu({
		editor,
		text: draft.text,
		// A draft this Mac saved opens with its menu shut, as a kept one does.
		shut: draft === EMPTY_CHANGE ? markedText(initial) : draft.text,
		caret: draft.caret,
		agent: agent.id,
		kinds: shell.mode === "message" ? ALL_TRIGGERS : SHELL_TRIGGERS,
		// The path is relative to the folder the search looked in, which only
		// the agent's device knows, so it stages from there.
		onPath: (path) =>
			filePills(attachments.getState().addPaths(context, [path], { foundIn: agent.id })),
		agentsOn: null,
		// Notes join the `@` menu once this agent's maxd can take them.
		notes: notesBlocked === null ? { own: ownProject, only: false } : null,
		gitPills,
		agentPill: agentRef,
		commands,
		offers,
		onCommand: (run) => {
			if (run === "new_agent") openNewAgent(services, ownProject);
			else setOpened(run);
		},
	});

	// Text for the message shows the message, not the command in shell mode.
	const leaveShell = useEffectEvent(() => shell.leave());
	const takeMessage = useEffectEvent((message: SentInput | null) =>
		message === null ? takeRewound() : putRewound(message)
	);

	// Quotes sent here from a timeline's menu or the sidebar, now and later,
	// go in at the caret the way a dropped one does, and so do comments on
	// the agent's changes or a pull request. Text goes after the draft, and
	// the message you took the agent back to before it.
	useEffect(() => {
		const take = () => {
			const handle = editor.current;
			if (!handle) return;
			const quotes = quoteInbox.take(agent.id);
			if (quotes.length === 0) return;
			for (const { rewound } of quotes) if (rewound !== undefined) takeMessage(rewound);
			const texts = quotes.flatMap(({ text }) => text ?? []);
			const pills = quotes
				.filter(({ quote, visual }) => quote !== undefined || visual !== undefined)
				.flatMap(({ quote, visual }, index): Segment[] => [
					...(index > 0 ? [{ type: "text", text: " " } as const] : []),
					...(quote
						? [{ type: "pill", pill: quote } as const]
						: visual
							? intake.placeVisual(visual)
							: []),
				]);
			const focus = quotes.some((quote) => quote.focus);
			// A snippet is for the message too, and no command takes it.
			if (quotes.some(({ quote }) => quote?.type === "snippet")) leaveShell();
			if (pills.length > 0) handle.dropSegments(pills, focus);
			if (texts.length > 0) {
				leaveShell();
				handle.append(texts.join("\n\n"), focus);
			}
			if (focus && pills.length === 0 && texts.length === 0) handle.focus();
		};
		take();
		return quoteInbox.watch(agent.id, take);
		// A visual stages with the context as it is when it lands.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [agent.id]);

	// A reply to what the agent asked, while it waits for your message and
	// nothing else in the pane asks you first.
	const suggestion = useSuggestion({
		agent: agent.id,
		timeline,
		draft,
		open:
			turn === "idle" &&
			actions.length === 0 &&
			shell.mode === "message" &&
			!sending &&
			!dictating,
		model: native.model,
	});

	const pills = useMemo(
		(): PillsContextValue => ({
			attachments,
			native,
			numbers: fileNumbers(draft.segments, (key) => {
				const chip = chips.find((each) => each.key === key);
				return chip && { name: chip.name, kind: chip.kind };
			}),
			now,
			agentOf: (id) => view.tables.agent.get(id) ?? null,
			deviceName: (id) => deviceName(view, id),
			agent: agent.id,
			timeline,
			openShell: () => terminalActions.openAgentShell(agent.id),
			access: (ref) => pillAccess(view, permissions, agent.id, device, ref),
		}),
		[
			agent.id,
			attachments,
			chips,
			device,
			draft.segments,
			native,
			now,
			permissions,
			terminalActions,
			timeline,
			view,
		]
	);

	const hasContent = !isBlank({ segments: draft.segments, gitItems: [] });
	const ready = (hasContent || dictating) && turn !== "offline" && !sending;
	const sends: Sends =
		sendTurn === "busy"
			? "busy"
			: sendTurn === "prompt"
				? "now"
				: sendTurn === "waiting"
					? "queue"
					: "send";
	const attached: Attached | null =
		placed.length > 0
			? { length: placed.length, count: chipCount(placed), summary: chipSummary(placed) }
			: null;
	const waitingNote = waitingForFiles
		? anyUploading(outgoing)
			? translate("Sends when the upload finishes")
			: translate("Sends when the files are ready")
		: null;
	// A local agent's speeds and context, live while its turn runs, then dimmed.
	const speed = kind === "local" ? localSpeed(view, agent) : null;
	// What the agent's terminal tabs do, where its device opens terminals.
	const terminal = supportsTerminals(view, device)
		? terminalButton(terminalsOf(view, agent.id))
		: null;
	// What the footer shows, so it measures itself again when that changes.
	const footerContent = [
		language,
		attached?.summary,
		speed?.text,
		terminal?.type === "running"
			? runningLabel(terminal.command, terminal.more)
			: terminal?.type,
		agent.model,
		agent.effort,
		agent.permission && runningMode(agent.permission),
		sends,
		busySend,
		canStop(turn),
		ready,
		waitingNote,
		shell.mode,
		dictating,
	].join("|");

	return (
		<PillsContext value={pills}>
			<div className="composer">
				<SwitchPill
					look={switching}
					busy={pending.has(SWITCHING)}
					onAsk={(ask) => void onSwitch(ask)}
				/>
				<QueuedList
					messages={waiting}
					now={nowMode(sendTurn)}
					pending={pending}
					agent={agent}
					onSteer={(message) => void steerNow(message)}
					onStart={(message) => void startNow(message)}
					onEdit={(message) => void edit(message)}
					onRemove={(message) => void remove(message)}
				/>
				<div
					ref={box}
					{...DICTATES}
					data-shell={shell.mode === "message" ? undefined : shell.mode}
					className="relative rounded-[10px] border border-input bg-subpanel focus-within:border-primary focus-within:shadow-focus"
					onFocus={compaction.onUse}
					onInput={compaction.onUse}
					onBlur={(event) => {
						// Clicking away closes the menu, though a click in it keeps the focus.
						if (!event.currentTarget.contains(event.relatedTarget)) pillMenu.close();
					}}
				>
					{pillMenu.element}
					{remote && (
						<UploadStrip
							chips={outgoing}
							samples={samples}
							device={where}
							linkDown={linkDown}
							onCancel={cancelUploads}
							onRetry={retryUploads}
						/>
					)}
					{turn === "prompt" && (
						<div
							data-prompt-strip=""
							className="flex h-[30px] items-center gap-2 border-b border-secondary px-3 text-[11.5px] text-muted-foreground"
						>
							<Clock aria-hidden className="size-3 shrink-0" strokeWidth={2.2} />
							<button
								type="button"
								className="hit shrink-0 cursor-pointer rounded-[4px] font-medium text-prompt-question-text outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
								onClick={() =>
									askForRequest(
										agent.id,
										agent.activity.state === "needs_input"
											? agent.activity.attention
											: null
									)
								}
							>
								{translate("Go to the request")}
							</button>
							<span className="truncate">
								{translate(
									"Anything you send now waits until {{value1}}'s next turn.",
									{
										value1: agentKindName(
											agent,
											view.tables.account,
											view.tables.model_server
										),
									}
								)}
							</span>
						</div>
					)}
					{turn !== "prompt" && actions[0] ? (
						<ActionStrip
							text={
								onAction
									? waitsStripText(
											agentKindName(
												agent,
												view.tables.account,
												view.tables.model_server
											)
										)
									: openStripText(actions.length)
							}
							onGo={() => askForRequest(agent.id, actions[0]?.id ?? null)}
						/>
					) : null}
					{/* Not for a shell command, which is no message. */}
					{leadLine && shell.mode === "message" ? (
						<LeadLine
							lead={leadLine.lead.id}
							title={leadLine.lead.title}
							before={leadLine.before}
							after={leadLine.after}
						/>
					) : null}
					{compaction.tokens !== null ? (
						<OfferLine text={compactOfferText(compaction.tokens)}>
							<OfferButton
								primary
								disabled={compacting || sending}
								onClick={() => void compact()}
							>
								{translate("Compact")}
							</OfferButton>
							<OfferButton onClick={compaction.close}>
								{translate("Not now")}
							</OfferButton>
						</OfferLine>
					) : (
						suggestion.offer && <SuggestionOffer model={native.model} />
					)}
					{shell.field}
					<PromptEditor
						ref={editor}
						native={native}
						gitPills={gitPills}
						label={translate("Message {{title}}", { title: recipient })}
						placeholder={placeholderFor(
							sendingActivity(agent, activity),
							agent.title,
							where,
							leadLine?.lead.title ?? null
						)}
						menuAttributes={pillMenu.attributes}
						commandHint={hint === null ? null : { text: draft.text, hint }}
						suggestion={hint === null ? suggestion.shown : null}
						onHideSuggestion={suggestion.hide}
						initial={initial}
						onEnter={(withModifier) =>
							void send(sendModeFor(sendTurn, busySend, withModifier))
						}
						onHistoryKey={historyKey}
						onBang={shell.onBang}
						onAttach={() => void intake.pick()}
						onPaste={intake.paste}
						onDropFiles={intake.dropFiles}
						onDropTimelineFile={(file) => intake.dropTimelineFile(file)}
						onChange={changed}
						onCopy={(segments) => copyOf(segments, placing)}
						onMenuKey={pillMenu.onKey}
						onGitHover={hover.hover}
						onDropQuote={(quote) =>
							editor.current?.dropSegments([{ type: "pill", pill: quote }])
						}
						onDropVisual={intake.dropVisual}
					/>
					{/* The whole reply, which stays the same while you type along, so it's said once. */}
					<span role="status" className="sr-only">
						{suggestion.shown === null
							? ""
							: translate("Suggested reply: {{text}}. Press Tab to use it.", {
									text: suggestion.shown.typed + suggestion.shown.text,
								})}
					</span>
					<GitPillPreview
						store={gitPills}
						shown={hover.shown}
						now={now}
						onHold={hover.hold}
						onClose={hover.close}
					/>
					{confirming !== null && (
						<ControlConfirm
							holder={agent}
							asks={confirming.asks}
							onAnswer={confirming.answer}
						/>
					)}
					{error !== null && (
						<p role="alert" className="px-3 pb-1 text-[11.5px] text-status-error-text">
							{error}
						</p>
					)}
					<ImageNote
						account={account}
						model={agent.model}
						choices={models}
						chips={placed}
					/>
					<FooterRow
						shows={{
							sized: attached !== null && attached.summary !== attached.count,
							attachments: attached !== null,
							effort: effortShows,
							permission: offersPermission,
							speed: speed !== null,
							terminal: terminal !== null && terminal.type !== "idle",
						}}
						content={footerContent}
					>
						{(folded) => (
							<>
								<AttachButton
									attached={attached}
									folded={folded}
									onPick={() => void intake.pick()}
								/>
								{terminal && (
									// In the narrowest pane it's left to the More menu, so Send stays.
									<span className="contents @max-[300px]/pane:hidden">
										<TerminalButton
											agent={agent.id}
											state={terminal}
											folded={folded.has("terminal")}
										/>
									</span>
								)}
								{picks && (
									<ModelPicker
										kind={kind}
										model={agent.model}
										account={account}
										choices={models}
										moves={moves}
										local={localMenu(services, view, device)}
										foot={<AgentCliItems agent={agent} />}
										mark={oldCliNote(view, agent)?.text}
										folded={folded.has("model")}
										opens={opens("model")}
										queued={queuedModel(agent)}
										switching={switching}
										route={switching ? null : routeLook(view, agent, now)}
										onList={editsList(services, view, agent)}
										onPick={(model, to) =>
											void run("model", () =>
												pickModel(source, view, agent, model, to)
											)
										}
										onSwitch={(ask) => void onSwitch(ask)}
									/>
								)}
								{effortShows && (
									<EffortPicker
										effort={agent.effort ?? null}
										queued={agent.queued_switch?.effort ?? null}
										model={agent.model}
										choices={models}
										folded={folded.has("effort")}
										opens={opens("effort")}
										onPick={(effort) =>
											void run("effort", () =>
												pickEffort(source, view, agent, effort)
											)
										}
									/>
								)}
								{picks && agent.permission && (
									<PermissionPicker
										vendor={agent.vendor}
										acp={account?.acp}
										permission={agent.permission}
										folded={folded.has("permission")}
										opens={opens("permission")}
										onPick={(mode) =>
											pickMode(
												services,
												mode,
												() =>
													void run("permission", () =>
														source.setPermission(agent.id, mode)
													)
											)
										}
									/>
								)}
								{speed && <LocalSpeed speed={speed} folded={folded.has("speed")} />}
								{shell.runButton ?? (
									<SendButtons
										sends={sends}
										pick={busySend}
										ready={ready}
										waiting={waitingNote}
										stops={canStop(turn)}
										mic={
											<MicButton target={spoken} hint={!folded.has("keys")} />
										}
										folded={folded}
										onSend={(mode) => void send(mode)}
										onStop={stop}
									/>
								)}
							</>
						)}
					</FooterRow>
					{(over || agentOver || noteOver) && (
						<DropOverlay
							over={{ agents: agentOver, note: noteOver, quote: quoteOver }}
							hasContent={hasContent}
							noteBlocked={notesBlocked}
							to={`${translate("For ")}${recipient} ${translate(" on ")}${where}`}
						/>
					)}
				</div>
			</div>
		</PillsContext>
	);
};
