// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What you sent, on the right in a bubble, with a button under it that
// takes the agent back to there, the files the agent sent you, on the left
// in a frame, and the agent's reply as Markdown across the column, with a
// button under it that copies the reply and, on the last one of a turn, one
// that forks the agent from there. A picture in either opens whole on a
// click, and a video plays in its place. A file you placed in your message's text
// carries the number its pill shows, and an agent's excerpt goes to the
// agent without showing as a file. An update the agent posts while it
// keeps working shows as a card with a primary edge. Each is an article
// under a heading only a screen reader hears, which says who wrote it.

import { File, FileText, Film, Folder, Image, PencilLine, Split } from "lucide-react";
import { type ComponentProps, useId, useMemo, useRef } from "react";
import { useStore } from "zustand";

import type { AttachmentId, AttachmentRef, Timestamp, TurnId } from "@maxhq/shared/bindings";
import { sentMessage } from "@maxhq/shared/pills/sent";
import { forkAgent } from "@/app/fork-agent";
import { useServices, useView } from "@/app/services";
import { CopyButton } from "@/components/copy-button";
import { ActivityDot } from "@/components/status/dots";
import { Tooltip } from "@/components/ui/tooltip";
import { renderedHtml } from "@/agent-view/copy-markdown";
import { cn } from "@/lib/utils";
import { usualForms } from "@/raw-clipboard/prefs";
import { formatClock } from "@maxhq/shared/status/format";
import { type VisualOrigin, VisualOriginContext } from "@maxhq/shared/visuals/origin";
import { visualVersions } from "@maxhq/shared/visuals/versions";

import { rowName, useRow } from "@maxhq/shared/agent-view/context";
import {
	FORK_WORDS,
	forkableTurns,
	useForkState,
	useForkTurn,
} from "@maxhq/shared/agent-view/fork";
import { canRewind, REWIND_WORDS, rewindBlocked } from "@maxhq/shared/agent-view/rewind";
import { startedTurn } from "@maxhq/shared/timeline/rewind-turn";
import { askRewind } from "../rewind-dialog";
import { DownloadButton } from "../download";
import { useFileDrag } from "../file-drag";
import {
	attachmentMeta,
	formatBytes,
	saidBy,
	sentFilesLine,
} from "@maxhq/shared/agent-view/format";
import { isVideo } from "@maxhq/shared/agent-view/viewer-files";
import { Markdown } from "../markdown";
import { DeviceVideo } from "../markdown-media";
import { CommandsFor } from "../inline-command";
import { PictureSet } from "../picture-set";
import { PictureThumb } from "../picture-viewer";
import { Spinner } from "../icons";
import { useRuns } from "../run-menu";
import { SentText } from "./sent-text";
import type { ItemOf } from "./types";
import { t as translate, useI18n } from "@maxhq/shared/i18n";

/**
 * A message, by you or by the agent, named by who wrote it and when. The
 * name is a heading, so a screen reader can go from message to message, a
 * level over the headings in a reply. It can't be selected, so a copy and a
 * quote leave it out.
 */
const Said = ({
	by,
	at,
	className,
	children,
	...rest
}: {
	by: "you" | "agent";
	at: Timestamp | null;
} & ComponentProps<"article">) => {
	useI18n();
	const row = useRow();
	const id = useId();
	return (
		<article aria-labelledby={id} className={cn("relative", className)} {...rest}>
			<h2 id={id} className="sr-only select-none">
				{saidBy(by === "you" ? null : rowName(row), at)}
			</h2>
			{children}
		</article>
	);
};

const FILE_ICON = { pdf: FileText, file: File, folder: Folder, image: Image } as const;

// What a file is, with its size, and first the number its pill shows,
// such as "PDF 1, 412 KB".
const metaOf = (file: AttachmentRef, number: number | undefined): string =>
	number === undefined
		? attachmentMeta(file)
		: `${file.kind === "pdf" ? "PDF" : translate("Image")} ${number}, ${formatBytes(file.bytes)}`;

const FileChip = ({
	file,
	remote,
	number,
}: {
	file: AttachmentRef;
	remote: boolean;
	number?: number;
}) => {
	useI18n();
	const Icon = FILE_ICON[file.kind];
	const drag = useFileDrag(file);
	return (
		<div
			{...drag}
			title={file.path}
			className={cn(
				"flex h-10 max-w-[260px] min-w-0 items-center gap-2 rounded-lg border border-input bg-card pl-2",
				remote ? "pr-1.5" : "pr-3"
			)}
		>
			<span className="grid size-[26px] shrink-0 place-items-center rounded-[5px] bg-border text-secondary-foreground">
				<Icon size={14} strokeWidth={1.8} aria-hidden />
			</span>
			<span className="flex min-w-0 flex-col">
				<span className="truncate text-[12px] leading-tight text-foreground">
					{file.name}
				</span>
				<span className="truncate text-[11px] leading-tight text-muted-foreground">
					{metaOf(file, number)}
				</span>
			</span>
			{remote ? <DownloadButton path={file.path} name={file.name} /> : null}
		</div>
	);
};

// A picture with the number its pill shows, such as "Image 1", in a corner.
const NumberedThumb = ({ file, number }: { file: AttachmentRef; number: number | undefined }) => {
	useI18n();
	return number === undefined ? (
		<PictureThumb file={file} />
	) : (
		<div className="relative">
			<PictureThumb file={file} />
			<span className="pointer-events-none absolute top-1 left-1 rounded-[4px] bg-media/60 px-1.5 py-px text-[10.5px] font-medium text-media-foreground select-none">
				{translate("Image ")}
				{number}
			</span>
		</div>
	);
};

// A video with its player, and under it what a file's chip has: its name and
// size, to drag out as a file, and its download from another device.
const VideoFile = ({ file, remote }: { file: AttachmentRef; remote: boolean }) => {
	useI18n();
	const drag = useFileDrag(file);
	return (
		<div className="flex w-80 max-w-full min-w-0 flex-col gap-1">
			<DeviceVideo path={file.path} name={file.name} captioned={false} />
			<div
				{...drag}
				title={file.path}
				className="flex min-h-[22px] min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground"
			>
				<Film size={12} strokeWidth={1.9} aria-hidden className="shrink-0" />
				<span className="truncate text-foreground">{file.name}</span>
				<span className="shrink-0">{attachmentMeta(file)}</span>
				{remote ? <DownloadButton path={file.path} name={file.name} /> : null}
			</div>
		</div>
	);
};

// The pictures in a row above the videos, and the other files under them.
const Attachments = ({
	files,
	numbers,
}: {
	files: readonly AttachmentRef[];
	/** The number each placed image and PDF shows on its pill. */
	numbers?: ReadonlyMap<AttachmentId, number>;
}) => {
	useI18n();
	const { remote } = useRow();
	const images = files.filter((a) => a.kind === "image");
	const videos = files.filter(isVideo);
	const others = files.filter((a) => a.kind !== "image" && !isVideo(a));
	return (
		<>
			{images.length > 0 ? (
				<PictureSet>
					<div className="flex flex-wrap gap-2">
						{images.map((file) => (
							<NumberedThumb
								key={file.id}
								file={file}
								number={numbers?.get(file.id)}
							/>
						))}
					</div>
				</PictureSet>
			) : null}
			{videos.map((file) => (
				<VideoFile key={file.id} file={file} remote={remote} />
			))}
			{others.length > 0 ? (
				<div className="flex flex-wrap gap-2">
					{others.map((file) => (
						<FileChip
							key={file.id}
							file={file}
							remote={remote}
							number={numbers?.get(file.id)}
						/>
					))}
				</div>
			) : null}
		</>
	);
};

// The actions under a message or a finished reply. They show while the
// pointer is on it or one has focus, always on a touch screen, and while a
// fork from the reply is on its way.
const ACTIONS =
	"flex h-[22px] items-center opacity-0 transition-opacity duration-150 select-none group-hover/said:opacity-100 focus-within:opacity-100 has-aria-busy:opacity-100 pointer-coarse:opacity-100";

const ACTION_LOOK =
	"inline-flex h-[22px] items-center gap-1.5 rounded-[5px] px-[7px] text-[11.5px] text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-busy:cursor-default aria-busy:hover:bg-transparent aria-busy:hover:text-muted-foreground aria-disabled:cursor-default aria-disabled:opacity-50 aria-disabled:hover:bg-transparent aria-disabled:hover:text-muted-foreground";

// While the agent can't go back it stays, grayed out, and says why.
const RewindButton = ({ turn }: { turn: TurnId }) => {
	useI18n();
	const services = useServices();
	const { agent } = useRow();
	const blocked = useView((s) => rewindBlocked(s.view, agent));
	return (
		<Tooltip content={blocked ?? REWIND_WORDS.about}>
			<button
				type="button"
				aria-disabled={blocked !== null || undefined}
				onClick={() => {
					if (blocked === null) askRewind(services, agent, turn);
				}}
				className={ACTION_LOOK}
			>
				<PencilLine size={12} aria-hidden />
				{REWIND_WORDS.label}
			</button>
		</Tooltip>
	);
};

/**
 * A message you sent. One that started a turn has a button that takes the
 * agent back to just before it.
 */
export const UserMessage = ({ item }: { item: ItemOf<"user_message"> }) => {
	useI18n();
	const at = item.started_at ?? item.completed_at;
	const sent = useMemo(() => sentMessage(item), [item]);
	const { agent } = useRow();
	const goes = useView((s) => canRewind(s.view, agent));
	const turn = goes ? startedTurn(item) : null;
	return (
		<Said by="you" at={at} className="group/said flex flex-col items-end gap-1">
			<div className="flex max-w-[78%] min-w-0 flex-col gap-[9px] rounded-xl border border-track bg-secondary px-3 py-2.5">
				<Attachments files={sent.shown} numbers={sent.numbers} />
				{item.text ? (
					<SentText
						pieces={sent.pieces}
						files={sent.files}
						factsOf={sent.factsOf}
						numbers={sent.numbers}
					/>
				) : null}
			</div>
			<div className="flex min-w-0 items-center gap-1">
				{turn !== null ? (
					<div className={ACTIONS}>
						<RewindButton turn={turn} />
					</div>
				) : null}
				{at !== null ? (
					<span className="pr-1 text-[11px] text-muted-foreground tabular-nums">
						{item.delivery === "steer"
							? translate("{{clock}}, sent while it worked", {
									clock: formatClock(at),
								})
							: formatClock(at)}
					</span>
				) : null}
			</div>
		</Said>
	);
};

/** Files the agent sent you, with the message it sent with them. */
export const AgentAttachments = ({ item }: { item: ItemOf<"agent_attachments"> }) => {
	useI18n();
	const at = item.completed_at ?? item.started_at;
	const sent = sentFilesLine(item.attachments.length);
	return (
		<Said by="agent" at={at} className="flex flex-col items-start gap-1">
			<div className="flex max-w-[78%] min-w-0 flex-col gap-[9px] rounded-xl border border-track bg-card px-3 py-2.5">
				<Attachments files={item.attachments} />
				{item.text ? <Markdown text={item.text} className="gap-2" /> : null}
			</div>
			<span className="pl-1 text-[11px] text-muted-foreground tabular-nums">
				{at !== null ? `${sent}, ${formatClock(at)}` : sent}
			</span>
		</Said>
	);
};

/** An update the agent posted while it keeps working, with any files it sent. */
export const AgentUpdate = ({ item }: { item: ItemOf<"agent_update"> }) => {
	useI18n();
	const at = item.completed_at ?? item.started_at;
	const files = item.attachments ?? [];
	return (
		<Said
			by="agent"
			at={at}
			data-update
			className="flex max-w-[78%] min-w-0 flex-col gap-1.5 rounded-lg border border-border border-l-[3px] border-l-primary bg-card px-3 py-2.5"
		>
			<div className="flex items-center gap-2 text-[12.5px]">
				<ActivityDot look="update" decorative />
				<span className="font-semibold text-foreground-strong">
					{translate("Update", { context: "post" })}
				</span>
				{at !== null ? (
					<span className="text-[11px] text-muted-foreground tabular-nums">
						{formatClock(at)}
					</span>
				) : null}
			</div>
			{item.message ? <Markdown text={item.message} className="gap-2" /> : null}
			{files.length > 0 ? <Attachments files={files} /> : null}
		</Said>
	);
};

// A blinking bar after the last block while the reply streams in.
const CARET =
	"[&>:last-child]:after:ml-0.5 [&>:last-child]:after:text-muted-foreground [&>:last-child]:after:content-['▍'] motion-safe:[&>:last-child]:after:animate-pulse";

/**
 * Where the reply's visuals came from, so Tell the agent can quote their
 * errors back. An agent you only watch has no composer to quote into.
 */
const useOrigin = (item: ItemOf<"assistant_message">): VisualOrigin | null => {
	const { agent } = useRow();
	const found = useView((s) => s.view.tables.agent.get(agent));
	const title = found && found.control !== "observed" ? found.title : null;
	return useMemo(
		() => (title === null ? null : { agent: { id: agent, title }, item }),
		[agent, title, item]
	);
};

// The reply goes on the clipboard as its Markdown, and as plain HTML of what
// shows for an app that pastes formatting. With copy set to raw text in
// Settings it's the Markdown alone, as in a webview without ClipboardItem.
const writeReply = (text: string, shown: Element | null | undefined) => {
	if (
		usualForms().copy === "raw" ||
		!shown ||
		typeof ClipboardItem !== "function" ||
		typeof navigator.clipboard.write !== "function"
	) {
		return navigator.clipboard.writeText(text);
	}
	return navigator.clipboard.write([
		new ClipboardItem({
			"text/plain": new Blob([text], { type: "text/plain" }),
			"text/html": new Blob([renderedHtml(shown)], { type: "text/html" }),
		}),
	]);
};

// Copying a long conversation takes up to a minute, and the button says so
// meanwhile. It keeps its focus, and a press then does nothing.
const ForkButton = ({ turn }: { turn: TurnId }) => {
	useI18n();
	const services = useServices();
	const { agent } = useRow();
	const working = useForkState(services.source, agent, turn)?.state === "working";
	return (
		<Tooltip content={FORK_WORDS.about}>
			<button
				type="button"
				aria-busy={working || undefined}
				onClick={() => void forkAgent(services, agent, turn)}
				className={ACTION_LOOK}
			>
				{working ? <Spinner size={10} /> : <Split size={12} aria-hidden />}
				{working ? FORK_WORDS.working : FORK_WORDS.label}
			</button>
		</Tooltip>
	);
};

const ForkRefusal = ({ turn }: { turn: TurnId }) => {
	const { source } = useServices();
	const { agent } = useRow();
	const fork = useForkState(source, agent, turn);
	return fork?.state === "failed" ? (
		<p role="alert" className="text-[11.5px] text-status-error-text select-text">
			{fork.reason}
		</p>
	) : null;
};

/**
 * The agent's reply, and once it has finished, a button that copies its
 * Markdown. The last reply of a turn that ended has one that forks the
 * agent after that turn.
 */
export const AssistantMessage = ({ item }: { item: ItemOf<"assistant_message"> }) => {
	useI18n();
	const origin = useOrigin(item);
	const { agent, timeline } = useRow();
	const forkable = useView((s) => forkableTurns(s.view, agent));
	const turn = useForkTurn(timeline, item.id, forkable);
	const runs = useRuns(origin?.agent.id ?? null);
	const reply = useRef<HTMLElement>(null);
	const write = (text: string) =>
		writeReply(text, reply.current?.querySelector('[data-find="markdown"]'));
	// A reply with no words in a turn that showed a visual says nothing, so
	// it doesn't show at all.
	const blank = item.text.trim() === "";
	const hidden = useStore(
		timeline,
		(state) =>
			blank && item.turn !== null && visualVersions(state.items).turnHasVisual(item.turn)
	);
	if (hidden) return null;
	if (item.text === "" && item.streaming) {
		return (
			<p className="text-[13px] text-muted-foreground motion-safe:animate-pulse">
				{translate("Writing")}
			</p>
		);
	}
	// The reply keeps its place in the tree when it finishes, so it doesn't draw again.
	return (
		<Said
			ref={reply}
			by="agent"
			at={item.completed_at ?? item.started_at}
			aria-busy={item.streaming || undefined}
			className="group/said flex flex-col gap-1"
		>
			<VisualOriginContext value={origin}>
				<CommandsFor value={origin && runs && !item.streaming ? origin.agent.id : null}>
					<Markdown
						text={item.text}
						streaming={item.streaming}
						className={item.streaming ? `mt-0.5 gap-2.5 ${CARET}` : "mt-0.5 gap-2.5"}
					/>
				</CommandsFor>
			</VisualOriginContext>
			{!item.streaming && item.text.trim() !== "" ? (
				<div className={cn("-ml-[7px]", ACTIONS)}>
					<CopyButton
						text={item.text}
						write={write}
						title={translate("Copy the reply as Markdown")}
						className={ACTION_LOOK}
					/>
					{turn !== null ? <ForkButton turn={turn} /> : null}
				</div>
			) : null}
			{turn !== null ? <ForkRefusal turn={turn} /> : null}
		</Said>
	);
};
