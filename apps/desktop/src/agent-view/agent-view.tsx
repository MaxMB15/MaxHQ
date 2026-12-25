// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// One agent's conversation, the same for Claude and Codex: the header, the
// prompts for the ports its processes listen on, the timeline with its find
// bar, and the composer or, for a session in a terminal, the banner that
// says why there's none. The prompts and banners float over the timeline's
// ends, see conversation-cards. A stopped agent gets a Resume banner over its
// composer, or one that opens the agent it moved to, and a local ACP agent
// that needs a sign-in gets its sign-in card there. So does a folder still
// cloning or missing files a copy brought, and a notice while this Mac's
// maxd, which runs it, can't be reached. A question this Mac asks about an
// agent elsewhere, as whether it may move, sits there too, and so does a plan
// of the dispatcher's in its own pane. A local agent shows Loading model
// there while its model loads, and one in a worktree of its own the setup
// command that runs first. A file dropped or pasted on an answer field
// goes to the composer. It fills its parent and scrolls on its own, and any
// number can be open side by side. Its parts ask how much room this pane has,
// not the window. In a low one what's around the conversation folds to a line,
// sooner while something in it waits for you.

import { useCallback, useMemo, useState } from "react";
import { useStore } from "zustand";

import { useServices, useUi, useView } from "@/app/services";
import type {
	Agent,
	AgentId,
	AttentionAnswer,
	AttentionId,
	InlineRef,
} from "@maxhq/shared/bindings";

import { ErrorBoundary } from "@/components/error-boundary";
import { Composer } from "@/composer";
import { PanePlan } from "@/header/dispatcher/plan";
import { LocalMaxdNotice } from "@/main-area/local-maxd";
import { createPaneFiles, PaneFilesContext } from "@/composer/pane-files";
import { isRemoteDevice, PortOffers } from "@/ports";
import { TerminalDrawer } from "@/terminal/drawer";
import { awayAskOf } from "@maxhq/shared/agent-access/away-ask";
import { type RowContext, RowProvider } from "@maxhq/shared/agent-view/context";
import { subAgentLead, useKeepSubAgent } from "@maxhq/shared/agent-view/finished";
import { AwayAskCard } from "./away-ask";
import { CloneBanner } from "./clone-banner";
import { ConversationCards } from "./conversation-cards";
import { FindBar } from "./find/bar";
import { FindProvider } from "@maxhq/shared/agent-view/find-context";
import { useFind } from "./find/use-find";
import { AgentHeader } from "./header";
import type { JumpTarget } from "./jump";
import { LoadingModel } from "./loading-model";
import { OutsideBanner } from "./outside-banner";
import { TimelineQuotes } from "./quotes";
import { MakingBanner } from "./making-banner";
import { MovedBanner, movedAway } from "./moved-banner";
import { canResume, ResumeBanner } from "./resume-banner";
import { RunawayCards } from "./runaway-card";
import { needsSignIn } from "@maxhq/shared/settings/acp-agents";
import { agentKind, agentKindName } from "@maxhq/shared/status/agent-kind";
import { slideLead, spotOf } from "@maxhq/shared/ui/store";
import { TimelineList } from "./timeline-list";
import { useAutoOpen } from "./auto-open";
import { useTimeline } from "./use-timeline";
import { WorktreeSetupLine } from "./worktree-setup";

/**
 * One agent's conversation. Fills its parent's height. `onSending` hears
 * when the composer starts and ends a send.
 */
export const AgentView = ({
	agent,
	onSending,
}: {
	agent: Agent;
	onSending?: (sending: boolean) => void;
}) => {
	const { source, ui } = useServices();
	const timeline = useTimeline(agent.id);
	useAutoOpen(agent.id, timeline);
	const queued = useStore(timeline.store, (s) => s.queued);
	const device = useView((s) => s.view.tables.workspace.get(agent.workspace)?.device);
	const remote = useView((s) => (device ? isRemoteDevice(s.view, device) : false));
	const kind = useView((s) => agentKind(agent, s.view.tables.account));
	const name = useView((s) =>
		agentKindName(agent, s.view.tables.account, s.view.tables.model_server)
	);
	// So the pane can show the history once the sub-agent finishes.
	useKeepSubAgent(
		agent,
		useView((s) => subAgentLead(s.view.tables.agent, agent))
	);
	const subAgentsShown = useUi((s) => slideLead(s) === agent.id);
	const shownSubAgent = useUi((s) => spotOf(s, agent.id));
	const signIn = useView((s) =>
		needsSignIn(agent, agent.account ? s.view.tables.account.get(agent.account) : undefined)
	);
	const observed = agent.control === "observed";
	const waits = useView(
		(s) => agent.activity.state === "needs_input" || awayAskOf(s.view, agent.id) !== null
	);
	const moved = movedAway(agent);
	// The whole pane takes file drops for the composer, not only its box.
	const [pane, setPane] = useState<HTMLElement | null>(null);
	// And its answer fields hand their files to the composer.
	const [paneFiles] = useState(createPaneFiles);
	// The conversation's scroller, where you pick text to quote.
	const [scroller, setScroller] = useState<HTMLElement | null>(null);
	// What lets find and the setup line go to an item, once the list mounts.
	const [target, setTarget] = useState<JumpTarget | null>(null);
	const find = useFind(agent.id, timeline, pane, target);

	// Each answer names the feed's agent, so one to a card whose request
	// closed, as Done anyway, still finds its device.
	const answer = useCallback(
		(attention: AttentionId, value: AttentionAnswer, refs?: readonly InlineRef[]) =>
			source.answer(attention, value, refs, agent.id),
		[source, agent.id]
	);
	const toggleSubAgents = useCallback(
		(subAgent: AgentId) => {
			const state = ui.getState();
			if (spotOf(state, agent.id) === subAgent) state.closeSubAgents();
			else state.showSubAgent(agent.id, subAgent);
		},
		[ui, agent.id]
	);
	const row = useMemo<RowContext>(
		() => ({
			agent: agent.id,
			vendor: agent.vendor,
			kind,
			name,
			timeline: timeline.store,
			readOnly: observed,
			remote,
			answer,
			subAgentsShown,
			shownSubAgent,
			toggleSubAgents,
		}),
		[
			agent.id,
			agent.vendor,
			kind,
			name,
			timeline.store,
			observed,
			remote,
			answer,
			subAgentsShown,
			shownSubAgent,
			toggleSubAgents,
		]
	);

	return (
		<PaneFilesContext value={paneFiles}>
			<section
				ref={setPane}
				aria-label={agent.title}
				data-agent-pane={agent.id}
				data-waits={waits ? "" : undefined}
				className="[container:pane/size] flex h-full min-h-0 w-full min-w-0 flex-col bg-background"
			>
				<AgentHeader agent={agent} />
				<ConversationCards
					scroller={scroller}
					top={<PortOffers agent={agent} />}
					stays={
						<RowProvider value={row}>
							<AwayAskCard agent={agent.id} />
						</RowProvider>
					}
					asks={
						<>
							{observed ? <OutsideBanner agent={agent} /> : null}
							{signIn && !moved ? <ResumeBanner agent={agent} /> : null}
							<PanePlan agent={agent} />
							<RunawayCards agent={agent} />
						</>
					}
					folds={
						<>
							<CloneBanner
								workspace={agent.workspace}
								className="shrink-0 px-7 pb-2"
							/>
							<MakingBanner agent={agent.id} />
							{moved ? (
								<MovedBanner agent={agent} />
							) : canResume(agent) && !signIn ? (
								<ResumeBanner agent={agent} />
							) : null}
							{device ? (
								<div className="shrink-0 px-7 pb-3.5 empty:hidden">
									<LocalMaxdNotice
										device={device}
										className="mx-auto max-w-[744px]"
									/>
								</div>
							) : null}
							<LoadingModel agent={agent} />
							<WorktreeSetupLine
								agent={agent}
								timeline={timeline.store}
								target={target}
							/>
						</>
					}
				>
					<ErrorBoundary
						key={`${agent.id}:timeline`}
						part="timeline"
						className="h-auto min-h-0 flex-1"
					>
						<FindProvider store={find.store}>
							<RowProvider value={row}>
								<TimelineList
									agent={agent.id}
									timeline={timeline}
									observed={observed}
									startedAt={agent.started_at}
									ended={agent.link.state === "down"}
									endedAt={agent.link.state === "down" ? agent.link.since : null}
									onScroller={setScroller}
									onTarget={setTarget}
								/>
							</RowProvider>
						</FindProvider>
					</ErrorBoundary>
					<FindBar find={find} />
				</ConversationCards>
				<TimelineQuotes agent={agent} viewport={scroller} store={timeline.store} />
				{device ? (
					<ErrorBoundary key={`${agent.id}:composer`} part="composer" look="strip">
						<Composer
							agent={agent.id}
							device={device}
							queued={queued}
							timeline={timeline.store}
							dropTarget={pane}
							onSending={onSending}
						/>
					</ErrorBoundary>
				) : null}
				{device ? <TerminalDrawer agent={agent.id} device={device} /> : null}
			</section>
		</PaneFilesContext>
	);
};
