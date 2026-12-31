// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A file in the editor: where it is on top, its text, and what's under the
// cursor at the bottom. Between them comes a bar when an agent and you
// changed the same lines. A file that doesn't open says why and what you can
// do.

import { ChevronRight, Columns2, Eye, FileDiff, FilePen, Lock } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useStore } from "zustand";

import { type Services, useServices, useView } from "@/app/services";
import { CommentsBar } from "@/changes/comments";
import { commentsIn } from "@/changes/state";
import { Button, IconButton } from "@/components/ui/button";
import { RightClickMenu } from "@/components/ui/menu";
import { closePanel, guardClose } from "@/layout/close-guard";
import { editorPanes, keepTab, recentFiles } from "@/layout/editor-tabs";
import { panesOf } from "@/layout/panes";
import { keyHint, SHORTCUTS } from "@/layout/shortcuts";
import { Empty } from "@/main-area/empty";
import { viewerKind } from "@maxhq/shared/agent-view/viewer-files";
import type { FilesAt } from "@maxhq/shared/bindings";
import type { OpenDocument } from "@maxhq/shared/editor/documents";
import { inFolder } from "@maxhq/shared/editor/paths";
import type { EditorSession } from "@maxhq/shared/editor/session";
import { nameOf } from "@maxhq/shared/folders/path";
import { useI18n } from "@maxhq/shared/i18n";

import { AgentEdits } from "./agent-edits";
import { useAutoSave } from "./auto-save";
import { FileBar, GoneBar, useWriter } from "./bars";
import { useChangedLines } from "./changed-lines";
import { mayClose } from "./closing";
import { CodeHost, type CodeEditor } from "./code-host";
import { showInExplorer } from "./column-store";
import { useCommitted } from "./committed";
import { DiffHost } from "./diff-host";
import { FileIcon } from "./file-icon";
import { EDITOR_PART } from "./keys";
import { openAt } from "./open";
import { keepCode } from "./open-editors";
import { askReveal } from "./reveal";
import { agentOf, deviceAt, panesShowing, useDocument, useSession } from "./sessions";
import { SelectionBar } from "./selection-bar";
import { StatusLine } from "./status-line";
import { linesTaken, useTakenIn } from "./taken-in";
import { FileMenuItems } from "./text-menu";

const useAbsolute = (session: EditorSession | null, path: string): string | null => {
	const [top, setTop] = useState<string | null>(null);
	useEffect(() => {
		if (!session) return;
		const look = () => setTop(session.explorer.store.getState().root?.path ?? null);
		look();
		return session.explorer.store.subscribe(look);
	}, [session]);
	return top === null ? null : `${top.replace(/\/$/, "")}/${path}`;
};

/** Where the file is. A folder opens in the Explorer. */
const Crumbs = ({
	at,
	path,
	facts,
}: {
	at: FilesAt;
	path: string;
	facts: OpenDocument["facts"];
}) => {
	const { t } = useI18n();
	const services = useServices();
	const parts = path.split("/");
	return (
		<nav
			aria-label={t("Where the file is")}
			className="flex min-w-0 flex-1 items-center overflow-hidden text-[11.5px] whitespace-nowrap text-muted-foreground"
		>
			{parts.map((part, i) => {
				const here = parts.slice(0, i + 1).reduce(inFolder, "");
				if (i === parts.length - 1)
					return (
						<span
							key={here}
							className="inline-flex min-w-0 shrink-[0.2] items-center gap-1 px-1 text-secondary-foreground"
						>
							<FileIcon path={path} size={12} />
							<span className="truncate">{part}</span>
							{facts?.read_only ? (
								<Lock
									role="img"
									aria-label={t("Read-only")}
									size={10}
									strokeWidth={2}
									className="shrink-0"
								/>
							) : null}
						</span>
					);
				return (
					<span key={here} className="inline-flex min-w-0 items-center">
						<button
							type="button"
							title={t("Show {{name}} in the Explorer", { name: here })}
							onClick={() => showInExplorer(services, at, here)}
							className="min-w-0 truncate rounded-[3px] px-1 outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
						>
							{part}
						</button>
						<ChevronRight aria-hidden size={11} className="shrink-0 opacity-60" />
					</span>
				);
			})}
		</nav>
	);
};

const Says = ({ text, children }: { text: string; children?: ReactNode }) => (
	<div className="grid h-full place-items-center px-8">
		<div className="flex max-w-[48ch] flex-col items-center gap-3 text-center">
			<p className="text-[13px] text-muted-foreground">{text}</p>
			{children ? (
				<div className="flex flex-wrap justify-center gap-2">{children}</div>
			) : null}
		</div>
	</div>
);

/** Says the file is on its way, once that takes long enough to wonder. */
const Reading = ({ doc, name }: { doc: OpenDocument | null; name: string }) => {
	const { t } = useI18n();
	const [late, setLate] = useState(false);
	useEffect(() => {
		const timer = setTimeout(() => setLate(true), 250);
		return () => clearTimeout(timer);
	}, []);
	if (!late) return null;
	const { read, total } = doc?.state.kind === "reading" ? doc.state : { read: 0, total: 0 };
	return (
		<Empty>
			{total > 0
				? t("Reading {{name}}, {{percent, number}}%…", {
						name,
						percent: Math.floor((read / total) * 100),
					})
				: t("Reading {{name}}…", { name })}
		</Empty>
	);
};

/** Why a file didn't open, and the way on. */
const Refused = ({
	at,
	doc,
	session,
	absolute,
}: {
	at: FilesAt;
	doc: OpenDocument;
	session: EditorSession;
	absolute: string | null;
}) => {
	const { t } = useI18n();
	const services = useServices();
	const name = nameOf(doc.path);
	if (doc.state.kind !== "refused") return null;
	const { why, reason } = doc.state;
	const view = at.kind === "agent" && absolute !== null && viewerKind(name) !== null && (
		<Button onClick={() => panesOf(services).openFile(at.agent, absolute)}>
			{t("Show in the viewer")}
		</Button>
	);
	switch (why) {
		case "secret":
			return (
				<Says text={t("{{name}} looks like it holds a secret.", { name })}>
					<Button autoFocus onClick={() => void session.documents.open(doc.path, true)}>
						{t("Show it")}
					</Button>
				</Says>
			);
		case "binary":
			return <Says text={t("{{name}} isn't text.", { name })}>{view}</Says>;
		case "too_large":
			return (
				<Says
					text={t(
						"{{name}} is too big to edit here. Open it in another editor with Open in.",
						{ name }
					)}
				>
					{view}
				</Says>
			);
		case "missing":
			return (
				<Says text={t("{{name}} isn't there anymore.", { name })}>
					<Button onClick={() => void session.documents.open(doc.path)}>
						{t("Try again")}
					</Button>
				</Says>
			);
		default:
			return (
				<Says text={reason}>
					{why === "too_old" ? null : (
						<Button onClick={() => void session.documents.open(doc.path)}>
							{t("Try again")}
						</Button>
					)}
				</Says>
			);
	}
};

/** The pane you were in a file in last, by its ID. */
const useLastFile = (services: Services): string | null => {
	const last = () => {
		const api = panesOf(services).api();
		return (api && recentFiles(api)[0]) ?? null;
	};
	const subscribe = useCallback(
		(changed: () => void) => {
			const watching = panesOf(services).api()?.onDidActivePanelChange(changed);
			return () => watching?.dispose();
		},
		[services]
	);
	return useSyncExternalStore(subscribe, last);
};

/** The comments that wait for the agent, and the one you write on this file. */
const Comments = ({ pane, at, path }: { pane: string; at: FilesAt; path: string }) => {
	const services = useServices();
	const last = useLastFile(services) === pane;
	const agent = agentOf(services, at);
	const draft = useStore(commentsIn(services).store, ({ drafts }) =>
		agent === null ? undefined : drafts[agent]
	);
	const writes = draft?.path === path;
	// Of the files side by side, the one you were in last has the bar.
	if (agent === null || !(last || writes)) return null;
	return (
		<CommentsBar
			agent={agent}
			stray={writes ? draft : null}
			onShow={(shown) => openAt(services, at, shown)}
		/>
	);
};

// What an agent just did to the file, for a few seconds.
const NOTE_MS = 6_000;
const useNote = (doc: OpenDocument | null): string | null => {
	const { t } = useI18n();
	const taken = doc?.takenIn ?? null;
	const writer = useWriter(taken?.by);
	const [over, setOver] = useState<number | null>(null);
	const count = taken?.count ?? null;
	useEffect(() => {
		if (count === null) return;
		const timer = setTimeout(() => setOver(count), NOTE_MS);
		return () => clearTimeout(timer);
	}, [count]);
	if (!taken || over === count) return null;
	const lines = linesTaken(taken.edits).reduce(
		(sum, one) => sum + (one.gone ? 0 : one.last - one.first + 1),
		0
	);
	if (lines === 0)
		return writer
			? t("{{agent}} took lines out", { agent: writer })
			: t("Lines went as the file changed on disk");
	return writer
		? t("{{agent}} wrote {{count, number}} lines", { agent: writer, count: lines })
		: t("{{count, number}} lines changed on disk", { count: lines });
};

/** An editor pane's contents. */
export const EditorPaneFor = ({
	id,
	at,
	path,
	look,
	visible,
}: {
	/** The pane's ID. */
	id: string;
	at: FilesAt;
	path: string;
	look: "text" | "diff";
	/** Whether you can see it, or could a moment ago. Its editor is only there then. */
	visible: boolean;
}) => {
	const { t } = useI18n();
	const services = useServices();
	const session = useSession(at);
	const doc = useDocument(at, session, path);
	const absolute = useAbsolute(session, path);
	const [code, setCode] = useState<CodeEditor | null>(null);
	const [comparing, setComparing] = useState(false);
	const conflict = doc?.conflict ?? null;
	if (comparing && !conflict) setComparing(false);
	const compares = comparing && conflict?.disk != null;
	const here = useView((s) => deviceAt(s.view, at) !== undefined);
	const note = useNote(doc);
	const ready = doc?.state.kind === "ready" && doc.buffer !== null;
	const facts = doc?.facts ?? null;
	const readOnly = facts?.read_only === true || !here;
	const committed = useCommitted(session, path, ready && visible, facts?.secret === true);

	const own = useCallback(() => panesOf(services).api()?.getPanel(id), [services, id]);
	useEffect(() => guardClose(id, () => mayClose(services, at, path)), [id, services, at, path]);
	// Your first change keeps a tab you only looked at.
	const dirty = doc?.dirty === true;
	useEffect(() => {
		if (dirty) keepTab(own());
	}, [dirty, own]);
	useEffect(() => {
		keepCode(id, code);
		return () => keepCode(id, null);
	}, [id, code]);
	useAutoSave(session, path, code);
	useTakenIn(code, doc?.takenIn ?? null);
	const peek = useChangedLines(code, look === "text" && !compares ? committed : null, readOnly);

	// Text you'd lose stays to be read and copied.
	const left = !here && ready && dirty;
	if (!here && !left)
		return <Empty>{t("This agent isn't here. It may still be starting.")}</Empty>;

	const markdown = viewerKind(path) === "markdown";
	// Whichever editor shows once this is drawn, as Compare may be on its way out.
	const focusText = () => void setTimeout(() => askReveal(at, path, { spot: null, focus: true }));
	const close = () => {
		// It's gone from the disk and you said so, so nothing asks again.
		const pane = own();
		if (panesShowing(services, at, path) < 2) session?.documents.close(path);
		if (pane) closePanel(pane);
	};

	let body: ReactNode;
	if (!visible) body = null;
	else if (!session || !doc || doc.state.kind === "reading")
		body = <Reading doc={doc} name={nameOf(path)} />;
	else if (doc.state.kind === "refused" || !doc.buffer)
		body = <Refused at={at} doc={doc} session={session} absolute={absolute} />;
	else if (compares)
		body = (
			<DiffHost
				key="compare"
				pane={id}
				at={at}
				path={path}
				before={conflict!.disk!}
				side="disk"
				beforeLabel={t("{{path}} on disk", { path })}
				buffer={doc.buffer}
				readOnly={false}
				onEditor={setCode}
			/>
		);
	else if (look === "diff")
		body =
			committed === null ? (
				<Reading doc={doc} name={nameOf(path)} />
			) : committed.failure ? (
				<Says text={committed.failure} />
			) : (
				<DiffHost
					key="diff"
					pane={id}
					at={at}
					path={path}
					before={committed.text}
					side="committed"
					beforeLabel={t("{{path}} in the last commit", { path })}
					buffer={doc.buffer}
					readOnly={readOnly}
					onEditor={setCode}
				/>
			);
	else
		body = (
			<CodeHost
				key="text"
				pane={id}
				at={at}
				path={path}
				buffer={doc.buffer}
				readOnly={readOnly}
				onEditor={setCode}
			/>
		);

	return (
		<section
			aria-label={path}
			{...{ [EDITOR_PART]: "file" }}
			className="flex h-full min-h-0 flex-col bg-background"
		>
			<header className="flex h-[26px] shrink-0 items-center gap-1 border-b border-border pr-1.5 pl-2">
				<Crumbs at={at} path={path} facts={facts} />
				{ready && look === "text" ? (
					<AgentEdits at={at} path={path} absolute={absolute} code={code} />
				) : null}
				{markdown && at.kind === "agent" && absolute ? (
					<IconButton
						icon={Eye}
						label={t("Preview")}
						className="size-5"
						onClick={() =>
							panesOf(services).openFile(at.agent, absolute, { split: true })
						}
					/>
				) : null}
				{ready && look === "diff" ? (
					<IconButton
						icon={FilePen}
						label={t("Open the file")}
						className="size-5"
						onClick={() => openAt(services, at, path)}
					/>
				) : null}
				{ready && look === "text" && committed && committed.differs ? (
					<IconButton
						icon={FileDiff}
						label={t("Show what changed since the last commit")}
						className="size-5"
						onClick={() => openAt(services, at, path, { look: "diff" })}
					/>
				) : null}
				{ready ? (
					<IconButton
						icon={Columns2}
						label={`${t("Split the editor")} ${keyHint(SHORTCUTS.editorSplit)}`}
						className="size-5"
						onClick={() => openAt(services, at, path, { split: true, look })}
					/>
				) : null}
			</header>
			{left ? (
				<GoneBar text={doc!.buffer!.text} />
			) : doc && session ? (
				<FileBar
					doc={doc}
					session={session}
					comparing={compares}
					onCompare={setComparing}
					onClose={close}
					onDone={focusText}
				/>
			) : null}
			<RightClickMenu
				width="md"
				items={
					code && doc && session ? (
						<FileMenuItems
							at={at}
							path={path}
							absolute={absolute}
							code={code}
							secret={facts?.secret === true}
						/>
					) : null
				}
			>
				<div className="relative min-h-0 flex-1">{body}</div>
			</RightClickMenu>
			{peek}
			{code && doc ? (
				<SelectionBar at={at} path={path} code={code} secret={facts?.secret === true} />
			) : null}
			<Comments pane={id} at={at} path={path} />
			<StatusLine
				code={code}
				path={path}
				facts={facts}
				saving={doc?.saving === true}
				note={note}
			/>
		</section>
	);
};

/** How many of the open tabs hold a file of this name in another folder. */
export const sameNamed = (api: Parameters<typeof editorPanes>[0], path: string): boolean =>
	editorPanes(api).some((pane) => {
		const other = (pane.params as { path?: string } | undefined)?.path;
		return other !== undefined && other !== path && nameOf(other) === nameOf(path);
	});
