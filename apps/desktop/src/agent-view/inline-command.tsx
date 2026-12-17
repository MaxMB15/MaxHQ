// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A command in a reply's inline code. Click it for what a code block's Run ▾
// offers, and Copy. Agents name a command in a sentence as often as they ask
// you to run it, so at rest there's only a short bar at its start, where a
// file has a dotted line, and a play mark takes the bar's place under the
// pointer or with focus. Both sit in the room the code's box leaves beside
// its text, so nothing moves. Like a file's link it sits inside the code and
// adds no text, so the code copies, quotes and finds as before.
//
// A long reply can name dozens, so its commands share one Tab stop: Tab goes
// to the first, and ← and → go from one to the next.

import { Menu } from "@base-ui/react/menu";
import { createContext, type KeyboardEvent, type ReactNode, useRef, useState } from "react";

import type { AgentId } from "@maxhq/shared/bindings";
import { t, useI18n } from "@maxhq/shared/i18n";

import { CopyItem } from "./header-menu";
import { MESSAGE } from "./markdown-link";
import { RunEntries, RunPanel } from "./run-menu";
import "./inline-command.css";

/**
 * The agent that runs this reply's commands, once the reply is whole. Null
 * anywhere else, and for an agent that can't run any from here.
 */
export const CommandsFor = createContext<AgentId | null>(null);

const commandsIn = (message: Element | null): HTMLElement[] =>
	Array.from(message?.querySelectorAll<HTMLElement>("[data-command]") ?? []);

// One folded away in a `<details>` takes no focus.
const isFolded = (command: Element) => command.closest("details:not([open])") !== null;

/** Leaves Tab one stop among the message's commands, the first it can reach. */
export const setCommandStop = (message: Element) => {
	const all = commandsIn(message);
	const stop = all.find((command) => !isFolded(command)) ?? all[0];
	for (const command of all) command.tabIndex = command === stop ? 0 : -1;
};

/** Inline code that's a command, with its menu. */
export const InlineCommand = ({
	agent,
	command,
	children,
}: {
	agent: AgentId;
	command: string;
	children: ReactNode;
}) => {
	useI18n();
	const place = useRef<HTMLSpanElement>(null);
	// Null until the first click, so a reply draws no menu it doesn't show.
	const [open, setOpen] = useState<boolean | null>(null);

	const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
		if (event.altKey || event.ctrlKey || event.metaKey) return;
		const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
		if (step !== undefined) {
			const all = commandsIn(event.currentTarget.closest(MESSAGE)).filter(
				(each) => !isFolded(each)
			);
			all[all.indexOf(event.currentTarget) + step]?.focus();
		} else if (event.key === "Enter" || event.key === " ") setOpen(true);
		else return;
		event.preventDefault();
	};

	return (
		<>
			<span
				ref={place}
				role="button"
				tabIndex={-1}
				data-command
				aria-haspopup="menu"
				aria-expanded={open === true}
				title={t("Run or copy this command")}
				// It covers the code's box, whose own padding this takes back.
				className="inline-command relative -mx-[5px] cursor-pointer rounded-[3px] px-[5px] py-px outline-none focus-visible:ring-2 focus-visible:ring-ring"
				onKeyDown={onKeyDown}
				onClick={() => {
					// Letting go at the end of a selection is a click too.
					if (window.getSelection()?.isCollapsed ?? true) setOpen(true);
				}}
			>
				{children}
			</span>
			{open === null ? null : (
				<Menu.Root open={open} onOpenChange={setOpen}>
					<RunPanel
						anchor={place}
						align="start"
						label={t("Run this command")}
						className="max-w-[320px]"
					>
						<RunEntries agent={agent} command={() => command} />
						<CopyItem label={t("Copy")} text={command} />
					</RunPanel>
				</Menu.Root>
			)}
		</>
	);
};
