// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Go to a file: a search field over the files in an agent's folder, which
// opens the one you pick in a file pane. The names come from the agent's own
// device or container, through the same search as the composer's @ menu, and
// the file through the viewer, so neither reads more than they do. A line
// after the name, such as app.ts:42, opens it there.

import { Search } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from "react";

import { useServices, useView } from "@/app/services";
import { openRow } from "@/editor/explorer-actions";
import { FileIcon } from "@/editor/file-icon";
import { openNamed, reachesFiles, recentPaths, usesEditor } from "@/editor/open";
import { checkoutOf, useSession } from "@/editor/sessions";
import { Dialog } from "@/components/ui/dialog";
import { holdsCommand } from "@/layout/shortcuts";
import { cn } from "@/lib/utils";
import type { AgentId, FilesAt } from "@maxhq/shared/bindings";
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

/** What looking for a name gave. */
type Looked = {
	readonly files: readonly string[];
	readonly loading: boolean;
	/** Why there are none, when it's more than that none match. */
	readonly notice: string | null | undefined;
};

type OnPick = (path: string, line: number | undefined, split: boolean) => void;

/** Looks through the agent's folder, for the viewer. */
const NamedFiles = ({ agent, onPick }: { agent: AgentId; onPick: OnPick }) => {
	const { source } = useServices();
	const [typed, setTyped] = useState("");
	const { name } = readFileQuery(typed);
	const trigger = useMemo(() => ({ kind: "path" as const, query: name }), [name]);
	const { options, loading, notice } = useMenuContents({ ...ONLY_FILES, source, agent, trigger });
	const files = options.flatMap((one) => (one.kind === "path" && !one.folder ? [one.path] : []));
	return (
		<Body typed={typed} onType={setTyped} looked={{ files, loading, notice }} onPick={onPick} />
	);
};

/** How long you stop typing before the device looks. */
const PAUSE_MS = 40;

/** Looks through the whole checkout, for the editor. The files you have open come first. */
const CheckoutFiles = ({ at, onPick }: { at: FilesAt; onPick: OnPick }) => {
	const services = useServices();
	const session = useSession(at);
	const [typed, setTyped] = useState("");
	const { name } = readFileQuery(typed);
	const [found, setFound] = useState<{ files: readonly string[]; failure: string | null } | null>(
		null
	);
	const [asked, setAsked] = useState<string | null>(null);
	const [recent] = useState(() => recentPaths(services, at));
	useEffect(() => {
		if (!session) return;
		let current = true;
		const timer = setTimeout(() => {
			session.files.find(name).then(
				(matches) => {
					if (!current) return;
					const files = matches.flatMap((one) => (one.kind === "file" ? [one.path] : []));
					setFound({ files, failure: null });
					setAsked(name);
				},
				(error: unknown) => {
					if (!current) return;
					const failure = error instanceof Error ? error.message : String(error);
					setFound({ files: [], failure });
					setAsked(name);
				}
			);
		}, PAUSE_MS);
		return () => {
			current = false;
			clearTimeout(timer);
		};
	}, [session, name]);
	const files = [...new Set([...(name === "" ? recent : []), ...(found?.files ?? [])])];
	return (
		<Body
			typed={typed}
			onType={setTyped}
			looked={{ files, loading: asked !== name, notice: found?.failure }}
			onPick={onPick}
		/>
	);
};

const Body = ({
	typed,
	onType,
	looked: { files, loading, notice },
	onPick,
}: {
	typed: string;
	onType: (typed: string) => void;
	looked: Looked;
	onPick: OnPick;
}) => {
	const { t } = useI18n();
	const id = useId();
	const [at, setAt] = useState(0);
	const { line } = readFileQuery(typed);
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
					data-dialog-start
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
						onType(event.target.value);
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
						<FileIcon path={path} />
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
	const at = agent === null ? null : checkoutOf(services, agent);
	const checkout = at !== null && usesEditor(services) && reachesFiles(services, at);
	const title = useView((s) => (agent ? s.view.tables.agent.get(agent)?.title : undefined));
	return (
		<Dialog
			instant
			size="lg"
			open={agent !== null && title !== undefined}
			onOpenChange={(open) => {
				if (!open) goToFile(services, null);
			}}
			aria-label={t("Go to a file of {{title}}", { title: title ?? "" })}
			className="flex max-h-[min(480px,70vh)] flex-col overflow-hidden p-0"
		>
			{agent !== null && checkout ? (
				<CheckoutFiles
					at={at}
					onPick={(path, line, split) => {
						goToFile(services, null);
						openRow(services, at, path, {
							split,
							...(line === undefined ? {} : { spot: { line } }),
						});
					}}
				/>
			) : agent !== null ? (
				<NamedFiles
					agent={agent}
					onPick={(path, line, split) => {
						goToFile(services, null);
						openNamed(services, agent, path, { line, split });
					}}
				/>
			) : null}
		</Dialog>
	);
};
