// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the agent changed in the file you have open, one edit after the
// other: its timeline has each patch, and the lines a patch added are found
// again in the text, wherever they are now. Its name goes to the turn that
// made the last one you stepped to.

import { ArrowDown, ArrowUp } from "lucide-react";
import { useEffect, useState } from "react";

import { jumpToMessage } from "@/agent-view/jump";
import { useTimeline } from "@/agent-view/use-timeline";
import { useServices, useView } from "@/app/services";
import { IconButton } from "@/components/ui/button";
import type { AgentId, FilesAt, FilesRoot, ItemId } from "@maxhq/shared/bindings";
import { useI18n } from "@maxhq/shared/i18n";
import type { TimelineState } from "@maxhq/shared/timeline/apply";
import { patchLines } from "@maxhq/shared/timeline/diff";

import { type CodeEditor, goTo } from "./code-host";
import { pathIn } from "./paths";
import { agentOf, sessionAt } from "./sessions";

/** Lines an agent added together, and the edit it did that in. */
export type AgentEdit = { readonly item: ItemId; readonly lines: readonly string[] };

/** The runs of lines the agent's edits added to a file, the oldest first. */
export const editsOf = (
	{ items, order }: Pick<TimelineState, "items" | "order">,
	isFile: (named: string) => boolean
): AgentEdit[] =>
	order.flatMap((id) => {
		const item = items.get(id);
		if (item?.kind !== "file_change" || item.status !== "completed") return [];
		return item.changes.flatMap((change) => {
			if (change.patch === null || !isFile(change.path)) return [];
			const runs: string[][] = [];
			let run: string[] | null = null;
			for (const { type, text } of patchLines(change.patch)) {
				if (type !== "add") run = null;
				else if (run) run.push(text);
				else runs.push((run = [text]));
			}
			// A blank line or a lone brace is everywhere in a file.
			return runs
				.filter((lines) => lines.some((line) => /\w/.test(line)))
				.map((lines) => ({ item: id, lines }));
		});
	});

/** Where each edit's lines are in the text now, from the top down. One whose lines are gone is left out. */
export const placesOf = (
	edits: readonly AgentEdit[],
	text: readonly string[]
): { readonly line: number; readonly item: ItemId }[] => {
	const starts = new Map<string, number[]>(edits.map((edit) => [edit.lines[0]!, []]));
	text.forEach((line, i) => starts.get(line)?.push(i));
	const found = new Map<number, ItemId>();
	for (const { item, lines } of edits) {
		const at = starts
			.get(lines[0]!)
			?.find((start) => lines.every((line, i) => text[start + i] === line));
		// A later edit of the same lines is the one that counts.
		if (at !== undefined) found.set(at + 1, item);
	}
	return [...found].map(([line, item]) => ({ line, item })).sort((a, b) => a.line - b.line);
};

/** How long after a change in the timeline it's looked through again. */
const LOOK_AFTER_MS = 1_000;

const Steps = ({
	agent,
	root,
	path,
	code,
}: {
	agent: AgentId;
	root: FilesRoot;
	path: string;
	code: CodeEditor;
}) => {
	const { t } = useI18n();
	const services = useServices();
	const { store } = useTimeline(agent);
	const title = useView((s) => s.view.tables.agent.get(agent)?.title);
	const [edits, setEdits] = useState<readonly AgentEdit[]>([]);
	const [last, setLast] = useState<ItemId | null>(null);
	useEffect(() => {
		const isFile = (named: string) => pathIn(root, named) === path;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const look = () => {
			timer = undefined;
			setEdits(editsOf(store.getState(), isFile));
		};
		look();
		// Its text streams through the same store, so this doesn't look at
		// each word.
		const stop = store.subscribe(({ items }, before) => {
			if (items !== before.items) timer ??= setTimeout(look, LOOK_AFTER_MS);
		});
		return () => {
			clearTimeout(timer);
			stop();
		};
	}, [store, root, path]);
	if (edits.length === 0 || title === undefined) return null;

	const step = (by: 1 | -1) => {
		const places = placesOf(edits, code.getModel()?.getLinesContent() ?? []);
		if (places.length === 0) return;
		const here = code.getPosition()?.lineNumber ?? 0;
		const next =
			by === 1
				? (places.find(({ line }) => line > here) ?? places[0]!)
				: ([...places].reverse().find(({ line }) => line < here) ?? places.at(-1)!);
		setLast(next.item);
		goTo(code, { line: next.line });
		code.focus();
	};
	return (
		<span
			role="group"
			aria-label={t("What {{agent}} changed here", { agent: title })}
			className="flex min-w-0 shrink items-center text-[11px] text-muted-foreground"
		>
			<button
				type="button"
				title={t("Go to the edit in {{agent}}'s conversation", { agent: title })}
				onClick={() =>
					jumpToMessage(services, {
						agent,
						item: last ?? edits.at(-1)!.item,
						text: "",
						position: 0,
					})
				}
				className="max-w-[24ch] min-w-0 truncate rounded-[3px] px-1 text-(--pill-agent-text) outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
			>
				{title}
			</button>
			<IconButton
				icon={ArrowUp}
				label={t("Its edit before")}
				className="size-5 [&_svg]:size-3"
				onClick={() => step(-1)}
			/>
			<IconButton
				icon={ArrowDown}
				label={t("Its next edit")}
				className="size-5 [&_svg]:size-3"
				onClick={() => step(1)}
			/>
		</span>
	);
};

/** The agent's name with a step up and down its edits, once it has any in the file. */
export const AgentEdits = ({
	at,
	path,
	absolute,
	code,
}: {
	at: FilesAt;
	path: string;
	absolute: string | null;
	code: CodeEditor | null;
}) => {
	const services = useServices();
	const agent = agentOf(services, at) ?? (at.kind === "agent" ? at.agent : null);
	const root = absolute === null ? null : sessionAt(services, at)?.explorer.store.getState().root;
	if (!code || !root || agent === null) return null;
	return <Steps key={agent} agent={agent} root={root} path={path} code={code} />;
};
