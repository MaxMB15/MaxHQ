// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The card over the composer for a process of the agent that runs away:
// one that grew big while memory is short, one that kept more than four
// cores busy for minutes, or one still busy after the turn ended. It names
// the process and asks. Stop, the one word both apps use, ends it after
// the window's confirmation, Let it run stops the warning for that
// process's life. Nothing stops on its
// own. What `maxd` says back when it refuses shows on the card.

import { Activity } from "lucide-react";
import { useState } from "react";

import { letProcessRunFor, stopQuestion } from "@maxhq/shared/agent-limits/actions";
import { deviceLimitsOf } from "@maxhq/shared/agent-limits/device-usage";
import { processKey, runawayText } from "@maxhq/shared/agent-limits/usage";
import type { Agent, AgentUsage, Runaway } from "@maxhq/shared/bindings";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { useNow } from "@maxhq/shared/lib/clock";

import { useServices, useView } from "@/app/services";
import { confirmAndStop } from "@/agent-limits/stop";
import { cn } from "@/lib/utils";

const BUTTON =
	"inline-flex h-7 shrink-0 cursor-pointer items-center rounded-md px-2.5 text-[12px] font-semibold whitespace-nowrap disabled:cursor-default disabled:opacity-60";

const Card = ({
	agent,
	usage,
	runaway,
	othersWait,
}: {
	agent: Agent;
	usage: AgentUsage;
	runaway: Runaway;
	othersWait: boolean;
}) => {
	useI18n();
	const services = useServices();
	const now = useNow(30_000);
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<string | null>(null);
	const { title, body } = runawayText(agent.title, usage, runaway, now, othersWait);
	const process = { ...runaway.process, after_turn: runaway.kind === "leftover" || undefined };

	const act = (action: () => Promise<string | null>) => {
		setBusy(true);
		setFailure(null);
		void action().then((why) => {
			setBusy(false);
			setFailure(why);
		});
	};

	return (
		<section
			aria-label={title}
			className="mx-auto flex max-w-[744px] items-center gap-[11px] rounded-[10px] border border-status-busy/45 bg-card py-2.5 pr-3 pl-3.5"
		>
			<span
				aria-hidden
				className="grid size-[26px] shrink-0 place-items-center rounded-md border border-input bg-hover-card text-status-busy-text"
			>
				<Activity size={13} strokeWidth={2.2} />
			</span>
			<div className="flex min-w-0 flex-1 flex-col gap-[3px]">
				<h3 className="text-[13px] font-semibold text-foreground-strong">{title}</h3>
				<p className="text-[12px] leading-[1.45] text-muted-foreground">{body}</p>
				{failure ? (
					<p role="alert" className="text-[11.5px] text-status-error-text">
						{failure}
					</p>
				) : null}
			</div>
			<button
				type="button"
				disabled={busy}
				aria-label={stopQuestion(agent.title, process).action}
				onClick={() => act(() => confirmAndStop(services, agent, process))}
				className={cn(
					BUTTON,
					"bg-primary text-primary-foreground shadow-lit hover:bg-primary/90"
				)}
			>
				{translate("Stop")}
			</button>
			<button
				type="button"
				disabled={busy}
				onClick={() =>
					act(() => letProcessRunFor(services.source, agent.id, runaway.process))
				}
				className={cn(
					BUTTON,
					"border border-input font-medium text-secondary-foreground hover:bg-accent"
				)}
			>
				{translate("Let it run")}
			</button>
		</section>
	);
};

/** A card for each runaway process of `agent`, newest first, or nothing. */
export const RunawayCards = ({ agent }: { agent: Agent }) => {
	const othersWait = useView((s) => {
		const device = s.view.tables.workspace.get(agent.workspace)?.device;
		const limits = device === undefined ? null : deviceLimitsOf(s.view, device);
		return (limits?.waiting ?? 0) > 0;
	});
	const usage = agent.usage;
	const runaways = usage?.runaways ?? [];
	if (!usage || runaways.length === 0) return null;
	return (
		<div className="flex shrink-0 flex-col gap-2 px-7 pb-2">
			{[...runaways]
				.sort((a, b) => b.since - a.since)
				.map((runaway) => (
					<Card
						key={`${runaway.kind}:${processKey(runaway.process)}`}
						agent={agent}
						usage={usage}
						runaway={runaway}
						othersWait={othersWait}
					/>
				))}
		</div>
	);
};
