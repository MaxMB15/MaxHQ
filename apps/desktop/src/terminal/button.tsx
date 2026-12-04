// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The terminal button in the composer's footer, beside the paperclip. It
// shows or hides the agent's terminal drawer, as ⌃` does, and says what the
// drawer's tabs do: a green dot and the command one runs, or an amber lock
// while one asks for a password. As the pane narrows, the words go and the
// dot or the lock stays, and the button's tooltip and its accessible name
// keep them.

import type { AgentId } from "@maxhq/shared/bindings";
import { t, useI18n } from "@maxhq/shared/i18n";
import { runningLabel, type TerminalButtonState } from "@maxhq/shared/terminal/button";
import { Lock, SquareTerminal } from "lucide-react";

import { useServices } from "@/app/services";
import { ICON_BUTTON, ICON_LOOK, KEY } from "@/composer/footer";
import { Tooltip } from "@/components/ui/tooltip";
import { ariaKeys, keyHint, SHORTCUTS } from "@/layout/shortcuts";
import { cn } from "@/lib/utils";

import { clickTerminalButton } from "./actions";
import { drawerOf, useDrawers } from "./drawer-prefs";

/** What the button says it shows, such as "Terminal, npm run dev running". */
const nameOf = (state: TerminalButtonState): string => {
	if (state.type === "password") return t("Terminal asks for a password");
	if (state.type === "idle") return t("Terminal");
	return state.more > 0
		? t("Terminal, {{command}} and {{count, number}} more running", {
				command: state.command,
				count: state.more,
			})
		: t("Terminal, {{command}} running", { command: state.command });
};

/**
 * The terminal button, for the device's terminals as `state` says them.
 * `folded` drops its words.
 */
export const TerminalButton = ({
	agent,
	state,
	folded,
}: {
	agent: AgentId;
	state: TerminalButtonState;
	folded: boolean;
}) => {
	useI18n();
	const services = useServices();
	const open = useDrawers((drawers) => drawerOf(drawers, agent).open);
	const name = nameOf(state);
	const asks = state.type === "password";
	const words =
		folded || state.type === "idle"
			? null
			: asks
				? t("Password")
				: runningLabel(state.command, state.more);
	return (
		<Tooltip
			content={
				<>
					{name}{" "}
					<span className={cn(KEY, "text-muted-foreground")}>
						{keyHint(SHORTCUTS.terminal)}
					</span>
				</>
			}
		>
			<button
				type="button"
				aria-label={name}
				aria-pressed={open}
				aria-keyshortcuts={ariaKeys(SHORTCUTS.terminal)}
				className={cn(
					words === null
						? ICON_BUTTON
						: `inline-flex h-7 max-w-[160px] min-w-0 items-center gap-1.5 px-[7px] ${ICON_LOOK}`,
					"relative",
					asks
						? "bg-status-busy/10 text-status-busy-text hover:bg-status-busy/15 hover:text-status-busy-text"
						: open && "bg-selected text-primary hover:text-primary"
				)}
				onClick={() => clickTerminalButton(services, agent, asks ? state.terminal : null)}
			>
				{asks ? (
					<Lock aria-hidden className="size-3.5" strokeWidth={2} />
				) : (
					<SquareTerminal aria-hidden className="size-[15px]" strokeWidth={1.9} />
				)}
				{state.type === "running" && (
					<span
						aria-hidden
						data-running-dot=""
						className="absolute top-1 left-[17px] size-1.5 rounded-full bg-status-ready ring-[1.5px] ring-subpanel"
					/>
				)}
				{words !== null && (
					<span
						aria-hidden
						className={cn(
							"min-w-0 truncate whitespace-nowrap",
							asks
								? "text-[11.5px] font-semibold"
								: "font-mono text-[11px] text-foreground"
						)}
					>
						{words}
					</span>
				)}
			</button>
		</Tooltip>
	);
};
