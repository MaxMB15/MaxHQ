// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Run ▾ in an agent's header, beside Open in: the commands you saved for its
// project on its device, each a line that runs it in the agent's folder. One
// that runs there says so, shows its terminal on a click, and has Stop and
// Run again under it. While one that keeps running does, such as a dev
// server, the button has its name and a green dot, or only the dot beside its
// icon where the header folds its words. In a narrow pane the same lines are
// in the More menu.

import { ChevronDown, Pencil, Play, RotateCw, Square } from "lucide-react";
import { useMemo } from "react";
import { useStore } from "zustand";

import { endedLook } from "@/agent-view/items/user-run";
import { useServices, useSteadyView } from "@/app/services";
import {
	Menu,
	MenuItem,
	MenuPopup,
	MenuSeparator,
	MenuSubmenu,
	MenuTrigger,
} from "@/components/ui/menu";
import { chordFrom, chordHint } from "@/keys/chord";
import { cn } from "@/lib/utils";
import type { AgentId, ProjectCommand } from "@maxhq/shared/bindings";
import { t, useI18n } from "@maxhq/shared/i18n";
import { type CommandRun, runFor } from "@maxhq/shared/project-commands/runs";
import { type AgentCommands, commandsFor } from "@maxhq/shared/project-commands/saved";
import { endedText } from "@maxhq/shared/terminal/ended";

import {
	editCommands,
	ignoredStops,
	killCommand,
	runAgain,
	runCommand,
	stopCommand,
} from "./actions";

/** A command of the agent's project and where it runs in the agent's folder, if it does. */
type Line = { readonly command: ProjectCommand; readonly run: CommandRun | null };

/** What the menus draw. */
export type RunLines = AgentCommands & { readonly lines: readonly Line[] };

/** The commands for an agent and how each stands, or null until its project is known. */
export const useRunLines = (agent: AgentId): RunLines | null => {
	const view = useSteadyView();
	return useMemo(() => {
		const kept = commandsFor(view, agent);
		if (!kept) return null;
		const lines = kept.commands.map((command) => ({
			command,
			run: runFor(view, agent, command),
		}));
		return { ...kept, lines };
	}, [view, agent]);
};

const keyOf = ({ key }: ProjectCommand): string | undefined => {
	const chord = chordFrom(key);
	return chord ? chordHint(chord) : undefined;
};

const RunningDot = () => (
	<span aria-hidden className="flex size-icon shrink-0 items-center justify-center">
		<span className="size-2 rounded-full bg-status-ready" />
	</span>
);

/** How the last run of a command ended, for the end of its line. */
const Ended = ({ run }: { run: CommandRun }) => {
	const { status } = run.terminal;
	if (status.state !== "exited") return null;
	return <span className={endedLook(status).color}>{endedText(status, null)}</span>;
};

/** One command's lines. */
const CommandLines = ({
	agent,
	line: { command, run },
	off,
	onFail,
}: {
	agent: AgentId;
	line: Line;
	off: boolean;
	onFail: (text: string) => void;
}) => {
	const services = useServices();
	const ignored = useStore(ignoredStops(services), ({ terminals }) =>
		run ? terminals.has(run.terminal.id) : false
	);
	const { name } = command;
	const running = run?.running === true;
	return (
		<>
			<MenuItem
				icon={running ? <RunningDot /> : Play}
				label={name}
				aria-label={
					running
						? t("{{name}} is running. Show its terminal", { name })
						: t("Run {{name}}", { name })
				}
				detail={
					<span title={command.command} className="block truncate font-mono">
						{command.command}
					</span>
				}
				end={running ? t("Running") : run ? <Ended run={run} /> : null}
				keys={keyOf(command)}
				disabled={off}
				onClick={() => void runCommand(services, agent, command, onFail)}
			/>
			{running ? (
				// Set in, so they read as this command's and not as two more.
				<div role="group" aria-label={name} className="pl-[23px]">
					<MenuItem
						icon={Square}
						label={ignored ? t("Force stop") : t("Stop")}
						aria-label={
							ignored
								? t("Force {{name}} to stop", { name })
								: t("Stop {{name}}", { name })
						}
						danger={ignored}
						onClick={() =>
							void (ignored ? killCommand : stopCommand)(
								services,
								agent,
								command,
								onFail
							)
						}
					/>
					<MenuItem
						icon={RotateCw}
						label={t("Run again")}
						aria-label={t("Stop {{name}} and run it again", { name })}
						onClick={() => void runAgain(services, agent, command, onFail)}
					/>
				</div>
			) : null}
		</>
	);
};

/** Every line of the menu. */
const RunItems = ({
	agent,
	kept,
	onFail,
}: {
	agent: AgentId;
	kept: RunLines;
	onFail: (text: string) => void;
}) => {
	const services = useServices();
	return (
		<>
			{kept.blocked !== null ? (
				<p className="px-2 pt-1 pb-1.5 text-detail text-muted-foreground">{kept.blocked}</p>
			) : null}
			{kept.lines.map((line) => (
				<CommandLines
					key={line.command.name}
					agent={agent}
					line={line}
					off={kept.blocked !== null}
					onFail={onFail}
				/>
			))}
			<MenuSeparator />
			<MenuItem
				icon={Pencil}
				label={t("Edit commands…")}
				onClick={() => editCommands(services, kept.project)}
			/>
		</>
	);
};

const BUTTON =
	"inline-flex h-[22px] shrink-0 cursor-pointer items-center gap-[5px] rounded-md border border-track bg-secondary px-[7px] text-[11.5px] text-secondary-foreground outline-none hover:bg-border hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-popup-open:bg-border data-popup-open:text-foreground";

/** The header's button. Only for a project with commands. */
export const RunButton = ({
	agent,
	kept,
	folded,
	onFail,
}: {
	agent: AgentId;
	kept: RunLines;
	/** Whether it shows only its icon. */
	folded: boolean;
	onFail: (text: string) => void;
}) => {
	useI18n();
	const running = kept.lines.filter(({ run }) => run?.running);
	const shown = running.find(({ command }) => command.keeps_running) ?? running[0];
	const label = shown
		? running.length > 1
			? `${shown.command.name} +${running.length - 1}`
			: shown.command.name
		: t("Run");
	const names = running.map(({ command }) => command.name).join(", ");
	const words = shown
		? t("Run a command. Running now: {{names}}", { names })
		: t("Run a command");
	return (
		<Menu>
			<MenuTrigger aria-label={words} title={words} className={BUTTON}>
				{shown && !folded ? (
					<span aria-hidden className="size-2 shrink-0 rounded-full bg-status-ready" />
				) : (
					<span aria-hidden className="relative flex">
						<Play className="size-2.5 fill-current" strokeWidth={0} />
						{shown ? (
							<span className="absolute -top-1 -right-1 size-1.5 rounded-full bg-status-ready" />
						) : null}
					</span>
				)}
				<span className={cn(folded ? "sr-only" : "max-w-32 truncate")}>{label}</span>
				<ChevronDown aria-hidden size={11} strokeWidth={2.2} />
			</MenuTrigger>
			<MenuPopup align="end">
				<RunItems agent={agent} kept={kept} onFail={onFail} />
			</MenuPopup>
		</Menu>
	);
};

/**
 * The More menu's part: the same lines as a menu of their own while the
 * header has no room for the button, or the way to the first command.
 */
export const RunMenuItems = ({
	agent,
	kept,
	folded,
	onFail,
}: {
	agent: AgentId;
	kept: RunLines | null;
	/** Whether the header left the button out. */
	folded: boolean;
	onFail: (text: string) => void;
}) => {
	useI18n();
	const services = useServices();
	if (!kept?.takes) return null;
	if (kept.lines.length === 0) {
		if (!kept.keeps) return null;
		return (
			<MenuItem
				icon={Play}
				label={t("Add commands…")}
				detail={t("Such as Dev, Test and Build, to run with a click or a key.")}
				onClick={() => editCommands(services, kept.project)}
			/>
		);
	}
	if (!folded) return null;
	const running = kept.lines.filter(({ run }) => run?.running).length;
	return (
		<MenuSubmenu
			icon={running > 0 ? <RunningDot /> : Play}
			label={t("Run a command")}
			end={running > 0 ? t("{{count}} running", { count: running }) : undefined}
		>
			<RunItems agent={agent} kept={kept} onFail={onFail} />
		</MenuSubmenu>
	);
};
