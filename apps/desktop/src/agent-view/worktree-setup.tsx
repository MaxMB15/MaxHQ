// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The line above the composer about the setup command of an agent's
// worktree. While it runs, the line names it, and Start now lets the agent
// go ahead. After one that failed it says so until you dismiss it. Either
// way, Show output goes to the command's card in the conversation.

import { CircleAlert, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";

import { useServices, useView } from "@/app/services";
import { startNowFor } from "@maxhq/shared/agent-limits/actions";
import { setupOf, setupText } from "@maxhq/shared/agent-view/worktree-setup";
import type { Agent, ItemId } from "@maxhq/shared/bindings";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import type { TimelineStore } from "@maxhq/shared/timeline/store";
import { worktreeKitOn } from "@maxhq/shared/workspaces/worktrees";

import { Spinner } from "./icons";
import { flashRow, type JumpTarget, seekItem } from "./jump";
import { dismissSetup, useDismissedSetup } from "./setup-prefs";

const BUTTON =
	"h-[22px] shrink-0 rounded-[5px] border border-input bg-secondary px-2 text-[11.5px] text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

/** The line for `agent`, or nothing while there's nothing to say. */
export const WorktreeSetupLine = ({
	agent,
	timeline,
	target,
}: {
	agent: Agent;
	timeline: TimelineStore;
	/** What scrolls the agent's conversation, once it's there. */
	target: JumpTarget | null;
}) => {
	useI18n();
	const { source } = useServices();
	const kept = useView((s) => {
		const workspace = s.view.tables.workspace.get(agent.workspace);
		return workspace && agent.worktree
			? worktreeKitOn(s.view, workspace.project, workspace.device).setup
			: null;
	});
	const look = useStore(
		timeline,
		useShallow((s) => setupOf(agent, kept, s.items.values()))
	);
	const dismissed = useDismissedSetup(look?.state === "failed" ? look.card : null);
	const [starting, setStarting] = useState(false);
	const [failure, setFailure] = useState<string | null>(null);
	const seeking = useRef<(() => void) | null>(null);
	useEffect(() => () => seeking.current?.(), []);
	if (look === null || dismissed) return null;
	const { card } = look;
	const running = look.state === "running";
	// A failure from before the conversation's loaded part is in its notice there.
	if (!running && card === null) return null;

	const show = (target: JumpTarget, card: ItemId) => {
		seeking.current?.();
		target.hold();
		const done = () => {
			seeking.current = null;
		};
		seeking.current = seekItem(
			target,
			card,
			(row) => {
				done();
				flashRow(row);
			},
			done
		);
	};
	const start = async () => {
		setStarting(true);
		setFailure(await startNowFor(source, agent.id));
		setStarting(false);
	};

	return (
		<div className="shrink-0 px-7 pb-2">
			<div
				data-worktree-setup={look.state}
				className="mx-auto flex max-w-[744px] min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-1 text-[12px] text-muted-foreground"
			>
				<span className="flex min-w-0 flex-[1_1_240px] items-center gap-2">
					{running ? (
						<Spinner size={11} />
					) : (
						<CircleAlert
							aria-hidden
							size={12}
							strokeWidth={2.2}
							className="shrink-0 text-status-busy-text"
						/>
					)}
					<span
						role="status"
						title={look.command ?? undefined}
						className="line-clamp-3 min-w-0 break-words"
					>
						{setupText(look)}
					</span>
				</span>
				<span className="ml-auto flex shrink-0 items-center gap-1.5">
					{target !== null && card !== null ? (
						<button type="button" className={BUTTON} onClick={() => show(target, card)}>
							{translate("Show output")}
						</button>
					) : null}
					{running ? (
						<button
							type="button"
							className={BUTTON}
							disabled={starting}
							title={translate(
								"The agent starts without waiting. The setup command keeps running."
							)}
							onClick={() => void start()}
						>
							{translate("Start now")}
						</button>
					) : card !== null ? (
						<button
							type="button"
							aria-label={translate("Dismiss")}
							onClick={() => dismissSetup(card)}
							className="grid size-[18px] shrink-0 cursor-pointer place-items-center rounded-[5px] text-muted-foreground hover:bg-border hover:text-foreground"
						>
							<X aria-hidden size={11} strokeWidth={2.4} />
						</button>
					) : null}
				</span>
				{failure ? (
					<p role="alert" className="basis-full text-[11.5px] text-status-error-text">
						{failure}
					</p>
				) : null}
			</div>
		</div>
	);
};
