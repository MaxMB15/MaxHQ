// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The pills that take a place in the text: a file, a visual, a quote, an
// agent, a note, a command's output, a shell session's commands and a
// snippet. An agent pill also shows its level, Read or Control.
// Each is one atom that reads as one object mark, so the draft's offsets,
// spell check and the sent text all count it as one character. The nodes
// keep only what names the pill. A file's state lives in the composer's
// attachments, which each pill reads through context.

import type { Agent, AgentId, DeviceId, Timestamp } from "@maxhq/shared/bindings";
import {
	type AgentRef,
	type NoteRef,
	OBJECT_MARK,
	type OutputRef,
	type QuoteRef,
	type SessionRef,
	type SnippetPill as SnippetPillRef,
	type VisualPill as VisualPillRef,
} from "@maxhq/shared/pills/draft";
import { visualBytes } from "@maxhq/shared/visuals/visual";
import type { TimelineStore } from "@maxhq/shared/timeline/store";
import { useQuoteWent } from "@maxhq/shared/timeline/use-went";
import type { FileProgress } from "@maxhq/shared/pills/label";
import { type PillAccess, pillLevel, pillLevelWord } from "@maxhq/shared/agent-access/pill-level";
import { Extension, mergeAttributes, Node } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import {
	NodeViewWrapper,
	ReactNodeViewRenderer,
	type ReactNodeViewProps,
	useEditorState,
} from "@tiptap/react";
import { createContext, type ComponentType, use } from "react";
import { useStore } from "zustand";

import { useAgentKind } from "@/agent-view/icons";
import { jumpToQuote } from "@/agent-view/jump";
import { Markdown } from "@/agent-view/markdown";
import { NotePill as NotePillShown } from "@/notes/pill";
import { type FileRecord, presentPill } from "@/pills/registry";
import { ShownPill } from "@/pills/shown";
import { ReadVisualPage, ScaledVisual } from "@/visuals/visual-preview";

import { type AttachmentsStore, type Chip, chipDetail } from "./attachments";
import { lineBefore, PILL_NAMES, PILL_NODES } from "./doc";
import { LevelBadge } from "./level-badge";
import type { ComposerNative } from "./native";
import { useOutputPill } from "./output-pill";
import { placeSegments } from "./placing";
import { useSessionPill } from "./session-pill";
import { useThumbnail } from "./thumbnail";
import { t as translate, useI18n } from "@maxhq/shared/i18n";

/** What the pills in one composer read. */
export type PillsContextValue = {
	readonly attachments: AttachmentsStore;
	readonly native: ComposerNative;
	/** Each image's and PDF's number, by the file's key. */
	readonly numbers: ReadonlyMap<string, number>;
	readonly now: Timestamp;
	readonly agentOf: (id: string) => Agent | null;
	readonly deviceName: (id: DeviceId) => string | null;
	/** The composer's agent, which reads a staged visual's page when the composer doesn't hold it. */
	readonly agent?: AgentId;
	/** The agent's timeline, where an output pill finds its command once it ends. */
	readonly timeline?: TimelineStore;
	/** Opens the agent's Agent shell in the terminal panel, which a click on its pill does. */
	readonly openShell?: () => void;
	/**
	 * What an agent pill can give the composer's agent past reading it, or
	 * null for a pill of that agent itself. Without it, agent pills show no
	 * level, as in a box whose message doesn't go to an agent.
	 */
	readonly access?: (ref: AgentRef) => PillAccess | null;
};

export const PillsContext = createContext<PillsContextValue | null>(null);

/** How long the agents' pills wait to say how long ago each agent was active again. */
export const PILL_CLOCK_MS = 30_000;

const usePills = (): PillsContextValue => {
	const value = use(PillsContext);
	if (!value) throw new Error("A pill needs its composer's context");
	return value;
};

/** How far a file has got, the way its pill says it. */
export const progressOf = (chip: Chip): FileProgress => {
	switch (chip.state) {
		case "staging":
			return { state: "staging" };
		case "uploading": {
			const upload = chip.upload;
			const percent =
				upload && upload.total > 0
					? Math.min(100, Math.round((upload.sent / upload.total) * 100))
					: null;
			return { state: "uploading", percent };
		}
		case "failed":
			return { state: "failed", error: chip.error ?? translate("Couldn't get it ready") };
		case "staged":
			return { state: "ready" };
	}
};

const MISSING: FileRecord = {
	get name() {
		return translate("Removed file");
	},
	kind: "missing",
	bytes: null,
	mime: null,
	path: null,
	image: null,
	fullImage: false,
	number: undefined,
	progress: { state: "ready" },
};

/** A thumbnail big enough for the preview too. */
const THUMBNAIL_SIZE = 320;

const ACTION =
	"h-6 rounded-[5px] border border-input bg-secondary px-2 text-[11.5px] text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring";

/** Keeps the caret in the text box when a button in a pill's preview is pressed. */
const keepFocus = (event: { preventDefault: () => void }) => event.preventDefault();

const FilePillView = ({ node, selected, deleteNode }: ReactNodeViewProps) => {
	useI18n();
	const { attachments, native, numbers, now } = usePills();
	const key = String(node.attrs.key);
	const chip = useStore(attachments, (state) => state.chips.find((each) => each.key === key));
	const thumbnail = useThumbnail(
		native,
		chip?.kind === "image" && chip.preview === null ? chip.source : null,
		THUMBNAIL_SIZE
	);
	const file: FileRecord = chip
		? {
				name: chip.name,
				kind: chip.kind,
				bytes: chip.bytes,
				mime: chip.mime,
				path: chip.source ?? chip.ref?.path ?? null,
				image: chip.preview ?? thumbnail ?? chip.ref?.thumbnail ?? null,
				fullImage: chip.preview !== null,
				number: numbers.get(key),
				progress: progressOf(chip),
				...(chip.state === "failed" ? {} : { detail: chipDetail(chip) }),
			}
		: MISSING;
	const presentation = presentPill({ kind: "attachment", file }, { now });
	const footer = chip?.state === "failed" && (
		<div className="mt-2 flex gap-1.5">
			{chip.retryable && (
				<button
					type="button"
					className={ACTION}
					onMouseDown={keepFocus}
					onClick={() => attachments.getState().retry(key)}
				>
					{translate("Retry")}
				</button>
			)}
			<button
				type="button"
				className={ACTION}
				onMouseDown={keepFocus}
				onClick={() => deleteNode()}
			>
				{translate("Remove")}
			</button>
		</div>
	);
	return (
		<NodeViewWrapper as="span" className="pill-node" contentEditable={false}>
			<ShownPill presentation={presentation} selected={selected} footer={footer || null} />
		</NodeViewWrapper>
	);
};

const VisualPillView = ({ node, selected, deleteNode }: ReactNodeViewProps) => {
	useI18n();
	const { attachments, agent, now } = usePills();
	const ref = node.attrs.ref as VisualPillRef;
	const chip = useStore(attachments, (state) => state.chips.find((each) => each.key === ref.key));
	const page =
		chip?.page !== undefined ? (
			<ScaledVisual html={chip.page} title={ref.title} />
		) : chip?.ref && agent !== undefined ? (
			// A page the composer doesn't hold, such as one from a message
			// brought back to edit, is read once the preview opens.
			<ReadVisualPage agent={agent} file={chip.ref} title={ref.title} />
		) : null;
	const presentation = presentPill(
		{
			kind: "visual",
			title: ref.title,
			from: ref.from,
			bytes: chip?.page !== undefined ? visualBytes(chip.page) : (chip?.bytes ?? null),
			progress: chip
				? progressOf(chip)
				: { state: "failed", error: translate("The page is gone") },
			page,
		},
		{ now }
	);
	const footer = chip?.state === "failed" && (
		<div className="mt-2 flex gap-1.5">
			{chip.retryable && (
				<button
					type="button"
					className={ACTION}
					onMouseDown={keepFocus}
					onClick={() => attachments.getState().retry(ref.key)}
				>
					{translate("Retry")}
				</button>
			)}
			<button
				type="button"
				className={ACTION}
				onMouseDown={keepFocus}
				onClick={() => deleteNode()}
			>
				{translate("Remove")}
			</button>
		</div>
	);
	return (
		<NodeViewWrapper as="span" className="pill-node" contentEditable={false}>
			<ShownPill presentation={presentation} selected={selected} footer={footer || null} />
		</NodeViewWrapper>
	);
};

const QuotePillView = ({ node, selected }: ReactNodeViewProps) => {
	useI18n();
	const { now, agent, timeline } = usePills();
	const ref = node.attrs.ref as QuoteRef;
	const gone = useQuoteWent(timeline, agent, ref) ? "row" : null;
	return (
		<NodeViewWrapper as="span" className="pill-node" contentEditable={false}>
			<ShownPill
				presentation={presentPill(
					{ kind: "quote", ref, gone, onJump: () => jumpToQuote(ref) },
					{ now }
				)}
				selected={selected}
			/>
		</NodeViewWrapper>
	);
};

const AgentPillView = ({
	node,
	selected,
	editor,
	getPos,
	updateAttributes,
}: ReactNodeViewProps) => {
	const { language } = useI18n();
	const { now, agentOf, deviceName, access } = usePills();
	const ref = node.attrs.ref as AgentRef;
	const agent = agentOf(ref.agent);
	const kind = useAgentKind(agent ?? { vendor: ref.vendor, account: null, local: null });
	// The words before the pill suggest its level, so it reads them as you type.
	const before = useEditorState({
		editor,
		selector: ({ editor: current }) => {
			const pos = getPos();
			const { doc } = current.state;
			return typeof pos === "number" && pos <= doc.content.size ? lineBefore(doc, pos) : "";
		},
	});
	const gives = access?.(ref) ?? null;
	const level = pillLevel(ref, before, language);
	const presentation = presentPill(
		{ kind: "agent", ref, agent, deviceName: deviceName(ref.device), agentKind: kind },
		{ now }
	);
	const shown = gives
		? {
				...presentation,
				aria: `${presentation.aria}, ${pillLevelWord(gives.older === null ? level : "read")}`,
				trail: (
					<LevelBadge
						level={level}
						access={gives}
						olderName={gives.older === null ? null : deviceName(gives.older)}
						onPick={(picked) => updateAttributes({ ref: { ...ref, level: picked } })}
					/>
				),
			}
		: presentation;
	return (
		<NodeViewWrapper as="span" className="pill-node" contentEditable={false}>
			<ShownPill presentation={shown} selected={selected} />
		</NodeViewWrapper>
	);
};

const NotePillView = ({ node, selected }: ReactNodeViewProps) => {
	useI18n();
	const { now } = usePills();
	return (
		<NodeViewWrapper as="span" className="pill-node" contentEditable={false}>
			<NotePillShown note={node.attrs.ref as NoteRef} now={now} selected={selected} />
		</NodeViewWrapper>
	);
};

const OutputPillView = ({ node, selected }: ReactNodeViewProps) => {
	useI18n();
	const { now, timeline } = usePills();
	const presentation = useOutputPill(node.attrs.ref as OutputRef, timeline, now);
	return (
		<NodeViewWrapper as="span" className="pill-node" contentEditable={false}>
			<ShownPill presentation={presentation} selected={selected} />
		</NodeViewWrapper>
	);
};

const SessionPillView = ({ node, selected }: ReactNodeViewProps) => {
	useI18n();
	const { now, timeline, agent, openShell } = usePills();
	const presentation = useSessionPill(node.attrs.ref as SessionRef, timeline, agent, now);
	return (
		<NodeViewWrapper as="span" className="pill-node" contentEditable={false}>
			<ShownPill presentation={presentation} selected={selected} onClick={openShell} />
		</NodeViewWrapper>
	);
};

const SnippetPillView = ({ node, selected, editor, getPos }: ReactNodeViewProps) => {
	const { t } = useI18n();
	const { now } = usePills();
	const { title, text } = node.attrs.ref as SnippetPillRef;
	// Puts its text in the pill's place, for words of yours in the middle of it.
	const edit = () => {
		const pos = getPos();
		if (typeof pos !== "number") return;
		const { state, view } = editor;
		const at = state.doc.resolve(pos);
		const end = pos + node.nodeSize;
		// Its Markdown reads as such only with an empty line around it.
		const before = at.parentOffset > 0 ? "\n\n" : "";
		const after = state.doc.textBetween(end, at.end(), "", OBJECT_MARK).trim() ? "\n\n" : "";
		const tr = placeSegments(state.tr, pos, end, [
			{ type: "text", text: before + text + after },
		]);
		view.dispatch(closeHistory(tr).scrollIntoView());
		editor.commands.focus();
	};
	const presentation = presentPill(
		{ kind: "snippet", title, preview: <Markdown text={text} /> },
		{ now }
	);
	return (
		<NodeViewWrapper as="span" className="pill-node" contentEditable={false}>
			<ShownPill
				presentation={presentation}
				selected={selected}
				footer={
					<div className="mt-2 flex">
						<button
							type="button"
							className={ACTION}
							onMouseDown={keepFocus}
							onClick={edit}
						>
							{t("Edit as text")}
						</button>
					</div>
				}
			/>
		</NodeViewWrapper>
	);
};

const pillNode = (
	name: string,
	attribute: "key" | "ref",
	view: ComponentType<ReactNodeViewProps>
) =>
	Node.create({
		name,
		group: "inline",
		inline: true,
		atom: true,
		selectable: true,
		draggable: false,
		addAttributes: () => ({
			[attribute]: {
				default: null,
				rendered: false,
			},
		}),
		parseHTML: () => [{ tag: `span[data-pill="${name}"]` }],
		renderHTML: ({ HTMLAttributes }) => [
			"span",
			mergeAttributes({ "data-pill": name }, HTMLAttributes),
		],
		renderText: () => OBJECT_MARK,
		addNodeView: () => ReactNodeViewRenderer(view, { as: "span", className: "pill-host" }),
	});

export const FilePill = pillNode(PILL_NODES.attachment, "key", FilePillView);
export const VisualPill = pillNode(PILL_NODES.visual, "ref", VisualPillView);
export const QuotePill = pillNode(PILL_NODES.quote, "ref", QuotePillView);
export const AgentPill = pillNode(PILL_NODES.agent, "ref", AgentPillView);
export const NotePill = pillNode(PILL_NODES.note, "ref", NotePillView);
export const OutputPill = pillNode(PILL_NODES.output, "ref", OutputPillView);
export const SessionPill = pillNode(PILL_NODES.session, "ref", SessionPillView);
export const SnippetPill = pillNode(PILL_NODES.snippet, "ref", SnippetPillView);

/**
 * Makes each pill read as one object mark wherever ProseMirror turns the
 * document into text, such as a paragraph's text and the text between two
 * positions.
 */
export const PillText = Extension.create({
	name: "pillText",
	extendNodeSchema: (extension) =>
		PILL_NAMES.has(extension.name) ? { leafText: () => OBJECT_MARK } : {},
});

/** Every extension the pills need. */
export const PILL_EXTENSIONS = [
	FilePill,
	VisualPill,
	QuotePill,
	AgentPill,
	NotePill,
	OutputPill,
	SessionPill,
	SnippetPill,
	PillText,
];
