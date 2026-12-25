// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Go to a file: a search field over the files in an agent's folder, which
// opens the one you pick in a file pane. The names come from the agent's own
// device or container, through the same search as the composer's @ menu, and
// the file through the viewer, so neither reads more than they do. A line
// after the name, such as app.ts:42, opens it there.

import { Dialog } from "@base-ui/react/dialog";
import { FileText, Search } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from "react";

import { useServices, useView } from "@/app/services";
import { panesOf } from "@/layout/panes";
import { holdsCommand } from "@/layout/shortcuts";
import { cn } from "@/lib/utils";
import { BACKDROP, POPUP } from "@/workspaces/new-workspace";
import type { AgentId } from "@maxhq/shared/bindings";
import { type MenuInputs, useMenuContents } from "@maxhq/shared/composer/menu";
import { nameOf, parentOf } from "@maxhq/shared/folders/path";
import { useI18n } from "@maxhq/shared/i18n";

import { goToFile, useGoToFile } from "./go-to-file-store";

// The @ menu lists agents, notes and skills too, and this lists only files.
const ONLY_FILES: Pick<MenuInputs, "agents" | "keep" | "skills"> = {
	agents: [],
	keep: null,
	skills: { cli: "claude", skills: null, loading: false, notice: null },
};

/** The name typed, and the line after it, if there's one. */
export const readFileQuery = (typed: string): { name: string; line: number | undefined } => {
	const found = /^(.*?):(\d+)$/.exec(typed.trim());
	return found
		? { name: found[1]!, line: Number(found[2]) }
		: { name: typed.trim(), line: undefined };
};

const Body = ({
	agent,
	onPick,
}: {
	agent: AgentId;
	onPick: (path: string, line: number | undefined, split: boolean) => void;
}) => {
	const { t } = useI18n();
	const id = useId();
	const { source } = useServices();
	const [typed, setTyped] = useState("");
	const [at, setAt] = useState(0);
	const { name, line } = readFileQuery(typed);
	const trigger = useMemo(() => ({ kind: "path" as const, query: name }), [name]);
	const { options, loading, notice } = useMenuContents({ ...ONLY_FILES, source, agent, trigger });
	const files = options.flatMap((one) => (one.kind === "path" && !one.folder ? [one.path] : []));
	const active = Math.min(at, files.length - 1);
	const row = useRef<HTMLDivElement>(null);
	useEffect(() => row.current?.scrollIntoView?.({ block: "nearest" }), [active]);

	const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.nativeEvent.isComposing || event.keyCode === 229) return;
		const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
		if (step !== 0 && files.length > 0) {
			event.preventDefault();
			setAt((active + step + files.length) % files.length);
		} else if (event.key === "Enter") {
			event.preventDefault();
			const path = files[active];
			if (path !== undefined && !event.repeat) onPick(path, line, holdsCommand(event));
		}
	};
	const said = loading ? t("Searching…") : (notice ?? t("No files match"));
	return (
		<>
			<div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-border px-4">
				<Search
					aria-hidden
					size={15}
					strokeWidth={2}
					className="shrink-0 text-muted-foreground"
				/>
				<input
					type="text"
					role="combobox"
					aria-label={t("Go to a file")}
					aria-expanded={files.length > 0}
					aria-controls={`${id}-list`}
					aria-autocomplete="list"
					aria-activedescendant={files.length > 0 ? `${id}-${active}` : undefined}
					placeholder={t("File name, or name:line")}
					spellCheck={false}
					autoCorrect="off"
					autoCapitalize="off"
					autoComplete="off"
					value={typed}
					onChange={(event) => {
						setTyped(event.target.value);
						setAt(0);
					}}
					onKeyDown={onKeyDown}
					className="h-full min-w-0 flex-1 bg-transparent text-[14px] text-foreground-strong outline-none placeholder:text-muted-foreground"
				/>
			</div>
			<div
				id={`${id}-list`}
				role="listbox"
				aria-label={t("Files")}
				// Focus stays in the field when you click a line.
				onMouseDown={(event) => event.preventDefault()}
				className="min-h-0 flex-1 overflow-y-auto p-1.5 empty:hidden"
			>
				{files.map((path, place) => (
					<div
						key={path}
						ref={place === active ? row : undefined}
						id={`${id}-${place}`}
						role="option"
						aria-selected={place === active}
						title={path}
						onPointerMove={() => setAt(place)}
						onClick={(event) => onPick(path, line, event.altKey || holdsCommand(event))}
						className={cn(
							"flex h-8 cursor-default items-center gap-2.5 rounded-[7px] px-2.5 text-[13px]",
							place === active &&
								"bg-selected shadow-[inset_0_0_0_1px_var(--selected-ring)]"
						)}
					>
						<FileText
							aria-hidden
							size={14}
							strokeWidth={1.9}
							className="shrink-0 text-muted-foreground"
						/>
						<span className="max-w-full shrink-0 truncate text-foreground">
							{nameOf(path)}
						</span>
						<span className="min-w-0 truncate text-[12px] text-muted-foreground">
							{parentOf(path)}
						</span>
					</div>
				))}
			</div>
			{files.length === 0 ? (
				<p className="px-4 py-8 text-center text-[13px] text-muted-foreground">{said}</p>
			) : null}
			<p role="status" className="sr-only">
				{files.length === 0
					? said
					: t("{{count, number}} results", { count: files.length })}
			</p>
		</>
	);
};

/** The dialog, shown while something asks for a file. */
export const GoToFileHost = () => {
	const { t } = useI18n();
	const services = useServices();
	const agent = useGoToFile();
	const title = useView((s) => (agent ? s.view.tables.agent.get(agent)?.title : undefined));
	return (
		<Dialog.Root
			open={agent !== null && title !== undefined}
			onOpenChange={(open) => {
				if (!open) goToFile(services, null);
			}}
		>
			<Dialog.Portal>
				<Dialog.Backdrop className={cn(BACKDROP, "transition-none")} />
				<Dialog.Popup
					aria-label={t("Go to a file of {{title}}", { title: title ?? "" })}
					className={cn(
						POPUP,
						"flex max-h-[min(480px,70vh)] w-[min(600px,calc(100vw-32px))] flex-col overflow-hidden p-0"
					)}
				>
					{agent !== null ? (
						<Body
							agent={agent}
							onPick={(path, line, split) => {
								goToFile(services, null);
								panesOf(services).openFile(agent, path, { line, split });
							}}
						/>
					) : null}
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
};
