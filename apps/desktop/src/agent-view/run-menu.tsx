// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Run ▾ on a shell code block in an agent's reply, and on a shell command
// the agent ran. A command in inline code opens the same entries, see
// inline-command.tsx. Nothing runs from the menu: Run puts the command in the
// agent's composer in shell mode, ready to read and edit, and Paste into
// terminal types it into the terminal panel without Enter. Only an agent
// that takes messages has one, and only while its device has terminals,
// so user messages, quotes and notes don't.

import { ChevronDown, Eye, LockKeyhole, PanelBottom, Play, SquareTerminal } from "lucide-react";
import type { ReactNode } from "react";

import type { AgentId } from "@maxhq/shared/bindings";
import { t, useI18n } from "@maxhq/shared/i18n";
import { supportsTerminals } from "@maxhq/shared/terminal/select";
import { commandOfBlock, isCommandBlock, runPlace } from "@maxhq/shared/terminal/shell";

import { useView } from "@/app/services";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { putCommand } from "@/composer/shell-mode";
import { keyHint, SHORTCUTS } from "@/layout/shortcuts";
import { withParts } from "@/lib/parts";
import { useTerminalActions } from "@/terminal";
import { useVisualOrigin } from "@maxhq/shared/visuals/origin";

/**
 * Whether the agent can run commands from here: it takes messages, and its
 * device has terminals.
 */
export const useRuns = (agent: AgentId | null): boolean =>
	useView((state) => {
		if (agent === null) return false;
		if (state.view.tables.agent.get(agent)?.control === "observed") return false;
		const place = runPlace(state.view, agent);
		return place !== null && supportsTerminals(state.view, place.device);
	});

/** Run ▾ and its menu. */
const RunPopup = ({ label, children }: { label: string; children: ReactNode }) => (
	<Menu>
		<MenuTrigger
			className="inline-flex h-[22px] shrink-0 items-center gap-1 rounded-[5px] bg-accent px-[7px] font-sans text-[11.5px] text-foreground outline-none hover:brightness-110 focus-visible:ring-2 focus-visible:ring-ring"
			aria-label={label}
		>
			<Play aria-hidden className="size-2.5 fill-current" strokeWidth={0} />
			{t("Run")}
			<ChevronDown aria-hidden className="size-3" strokeWidth={2.2} />
		</MenuTrigger>
		<MenuPopup align="end" width="fit">
			{children}
		</MenuPopup>
	</Menu>
);

/** Paste into terminal, which types the command into the panel without Enter. */
const PasteEntry = ({ agent, command }: { agent: AgentId; command: () => string }) => {
	const actions = useTerminalActions();
	return (
		<MenuItem
			icon={PanelBottom}
			label={t("Paste into terminal")}
			keys={keyHint(SHORTCUTS.terminal)}
			onClick={() => actions.pasteIntoDrawer(agent, command())}
		/>
	);
};

/**
 * Run ▾ for a code block that holds commands, as its language says or, for
 * a block with none, as its text does.
 */
export const RunMenu = (block: BlockToRun) =>
	isCommandBlock(block.code, block.lang) ? <ShellRunMenu {...block} /> : null;

type BlockToRun = {
	code: string;
	lang: string | null;
	/** The agent to run it for, or none for the one whose reply it's in. */
	agent?: AgentId;
};

const ShellRunMenu = ({ code, lang, agent: named }: BlockToRun) => {
	useI18n();
	// The reply around the block, when its agent takes messages.
	const origin = useVisualOrigin()?.agent.id ?? null;
	const agent = named ?? origin;
	const runs = useRuns(agent);
	if (agent === null || !runs) return null;
	return (
		<RunPopup label={t("Run this code")}>
			<RunEntries agent={agent} command={() => commandOfBlock(code, lang)} />
		</RunPopup>
	);
};

/** What a command in a reply offers: Run, Run privately and Paste into terminal. */
export const RunEntries = ({ agent, command }: { agent: AgentId; command: () => string }) => (
	<>
		<MenuItem
			icon={Eye}
			label={t("Run")}
			detail={t("The agent sees the output")}
			keys="!"
			onClick={() => putCommand(agent, command(), false)}
		/>
		<MenuItem
			icon={LockKeyhole}
			label={t("Run privately")}
			detail={t("The agent doesn't see it")}
			keys="!!"
			onClick={() => putCommand(agent, command(), true)}
		/>
		<MenuSeparator />
		<PasteEntry agent={agent} command={command} />
	</>
);

/**
 * Run ▾ for a shell command the agent ran, so you can run it yourself.
 * `agent` is null for an agent that doesn't take messages.
 */
export const CommandRunMenu = ({ agent, command }: { agent: AgentId | null; command: string }) => {
	useI18n();
	const runs = useRuns(agent);
	if (agent === null || !runs || command.trim() === "") return null;
	return (
		<RunPopup label={t("Run this command")}>
			<MenuItem
				icon={SquareTerminal}
				label={t("Run it yourself")}
				detail={withParts("In the composer with {{bang}}, ready to edit", {
					bang: <span className="font-mono">!</span>,
				})}
				onClick={() => putCommand(agent, command, false)}
			/>
			<PasteEntry agent={agent} command={() => command} />
		</RunPopup>
	);
};
