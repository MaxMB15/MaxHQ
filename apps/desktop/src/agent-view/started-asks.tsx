// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the agents a lead started wait on you for, over the lead's composer:
// one of their own cards at a time, under a line that says whose it is and
// goes to the next. Answering it is the same as in that agent's view.
//
// A key meant for the lead can't answer it. Nothing moves the focus here but
// a click or Tab, a card that takes another's place starts without it, and
// while the lead waits on you itself, or a dispatcher shows its plan, there's
// only a line, with no answers.
//
// A pane too small for a question beside its answers shows the header alone,
// where the name goes to the agent.

import { ChevronLeft, ChevronRight, ChevronUp } from "lucide-react";
import { type ReactNode, useRef } from "react";
import { useStore } from "zustand";

import { goToWaiting, openAgent } from "@/app/open-agent";
import { useServices, useSteadyView } from "@/app/services";
import { Button, IconButton } from "@/components/ui/button";
import { PaneFilesContext } from "@/composer/pane-files";
import { RowProvider } from "@maxhq/shared/agent-view/context";
import type { AgentId } from "@maxhq/shared/bindings";
import { useI18n } from "@maxhq/shared/i18n";
import { useShownFor } from "@maxhq/shared/lib/shown-for";
import { showHidden } from "@maxhq/shared/status/format";
import { cardFor } from "@maxhq/shared/timeline/output";
import { all } from "@maxhq/shared/view/replica";
import {
	ASK_PAUSE_MS,
	askPlace,
	asksLine,
	type StartedAsk,
	type StartedAsks as Asks,
	useStartedAsks,
} from "@maxhq/shared/view/started-asks";

import { AwayQuestion } from "./away-ask";
import { FoldLine } from "./conversation-cards";
import { AgentIcon } from "./icons";
import { ItemBodyView } from "./item-row";
import { useCardHandOff } from "./pane-focus";
import { STARTED_ASKS } from "./request";
import { useAgentRow } from "./use-agent-row";
import { useTimeline } from "./use-timeline";

/** Holds a card that answers for its first moment, however late it comes. */
const Paused = ({ children }: { children: ReactNode }) => (
	<div inert={!useShownFor(ASK_PAUSE_MS)}>{children}</div>
);

/** The card itself, from the agent's own timeline. Its prompt's words show until that's here. */
const Card = ({ agent, event, onOpen }: StartedAsk & { onOpen: () => void }) => {
	const { t } = useI18n();
	const timeline = useTimeline(agent.id);
	const row = useAgentRow(agent, timeline.store);
	const item = useStore(timeline.store, (s) => cardFor(s, event.id));
	const loading = useStore(timeline.store, (s) => s.status === "loading");
	return (
		<div className="min-h-0 overflow-y-auto px-1.5 pb-1.5 tight:hidden">
			<RowProvider value={row}>
				{event.away || item ? (
					<Paused>
						{item ? <ItemBodyView item={item} /> : <AwayQuestion event={event} />}
					</Paused>
				) : (
					<div className="flex flex-col items-start gap-2 px-1.5 pb-1.5">
						<p className="text-[12.5px] break-words text-foreground select-text">
							{showHidden(event.summary)}
						</p>
						{loading ? null : (
							<Button size="md" onClick={onOpen}>
								{t("Open {{title}}", { title: agent.title })}
							</Button>
						)}
					</div>
				)}
			</RowProvider>
		</div>
	);
};

/** One prompt with whose it is, the way to the others, and the way to fold them. */
const Shown = ({ agent, event, asks, at }: StartedAsk & { asks: Asks; at: number }) => {
	const { t } = useI18n();
	const services = useServices();
	const open = () => {
		openAgent(services, agent.id);
		goToWaiting(services, agent.id, event.id);
	};
	const total = asks.asks.length;
	const part = useRef<HTMLElement>(null);
	useCardHandOff(part);
	return (
		<section
			aria-label={t("Waiting on you: {{names}}", { names: agent.title })}
			ref={part}
			data-card=""
			className="mx-auto flex max-h-[calc(var(--conversation)*0.7)] max-w-[744px] flex-col rounded-[10px] border border-input bg-card"
		>
			<header className="flex h-8 shrink-0 items-center gap-1 pr-1 pl-3 text-[12px]">
				<AgentIcon agent={agent} size={13} className="mr-1 shrink-0" />
				<button
					type="button"
					title={t("Open {{title}}", { title: agent.title })}
					onClick={open}
					className="min-w-0 cursor-pointer truncate rounded-[4px] leading-[22px] font-semibold text-foreground-strong outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
				>
					{agent.title}
				</button>
				<span className="hidden shrink-0 text-secondary-foreground @min-[240px]/pane:tight:block">
					{t(" is waiting")}
				</span>
				<span className="min-w-1 flex-1" />
				{total > 1 ? (
					<>
						<IconButton
							icon={ChevronLeft}
							label={t("Previous request")}
							disabled={at === 0}
							onClick={() => asks.go(at - 1)}
						/>
						<span className="shrink-0 text-[11.5px] text-muted-foreground tabular-nums">
							{askPlace(at, total)}
						</span>
						<IconButton
							icon={ChevronRight}
							label={t("Next request")}
							disabled={at === total - 1}
							onClick={() => asks.go(at + 1)}
						/>
					</>
				) : null}
				<IconButton
					icon={ChevronUp}
					label={t("Hide until another agent asks")}
					aria-expanded
					onClick={asks.fold}
				/>
			</header>
			{/* Each its own card, so the focus and what you press never carry over to the next. */}
			<Card key={event.id} agent={agent} event={event} onOpen={open} />
		</section>
	);
};

/** The prompts of the agents `lead` started, or nothing while none waits. */
export const StartedAsks = ({ lead }: { lead: AgentId }) => {
	useI18n();
	const view = useSteadyView();
	// A dispatcher's plan sits over its composer too, and comes first.
	const plan = all(view, "dispatcher").some((each) => each.agent === lead && each.plan);
	const asks = useStartedAsks(view, lead, plan);
	const { index } = asks;
	const shown = index === null ? undefined : asks.asks[index];
	if (asks.asks.length === 0) return null;
	return (
		// A file dropped on an answer here isn't for the lead's composer.
		<PaneFilesContext value={null}>
			<div {...{ [STARTED_ASKS]: "" }} className="shrink-0 px-7 pb-2">
				{shown && index !== null ? (
					<Shown {...shown} asks={asks} at={index} />
				) : (
					<div className="mx-auto flex max-w-[744px]">
						<FoldLine
							text={asksLine(asks)}
							count={asks.asks.length}
							onToggle={asks.held ? undefined : asks.open}
						/>
					</div>
				)}
			</div>
		</PaneFilesContext>
	);
};
