// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// One row of an agent's feed, drawn by the renderer for its kind as on the
// desktop, and the space above it. A row reads its own item from the store, so
// a reply streaming in redraws only that reply. The agent screen and the
// dispatcher's sheet both show them.

import { useI18n } from "@maxhq/shared/i18n";

import { memo, type ReactElement } from "react";
import { View } from "react-native";
import { useStore } from "zustand";
import type { StoreApi } from "zustand/vanilla";

import type { TimelineItem } from "@maxhq/shared/bindings";
import { dismissBlocked } from "@maxhq/shared/agent-view/dismiss";
import { answerPlace } from "@maxhq/shared/pills/answer";
import { cardChanges, type FeedCard } from "@maxhq/shared/timeline/output";

import { useView } from "../../services";
import { actionOfItem, type ActionItem, isActionCall } from "../attention/action";
import { ActionCard } from "../attention/ActionCard";
import { AttentionCard } from "../attention/AttentionCard";
import { promptOfItem } from "../attention/prompt";
import { useLetsPhone } from "../phone/everything";
import { DispatcherChange } from "./DispatcherChange";
import { useFeed } from "./feed-context";
import { FoundRow } from "./FeedFind";
import type { FeedGoal } from "./find";
import { LimitWaitCard } from "./LimitWait";
import { AgentAttachments, AgentUpdate, AssistantMessage, UserMessage } from "./Messages";
import {
	CompactionRow,
	ErrorRow,
	ForkRow,
	HandoffRow,
	RoutedRow,
	InterruptedRow,
	NewSessionRow,
	NoticeRow,
	RewindRow,
	UnknownRow,
} from "./Notices";
import { PlanCard, TodosCard } from "./Plans";
import { UserRunRow, UserSessionRows } from "./RanCommands";
import { Reasoning } from "./Reasoning";
import { SubAgentCard } from "./SubAgentCard";
import {
	CommandRow,
	FileChangeRow,
	FileReadRow,
	OpenedFileRow,
	SearchRow,
	ToolCallRow,
	VisualRow,
	WebRow,
} from "./ToolRows";
import { TurnEnd, TurnSummaryRow } from "./TurnEnd";

// An approval or a question, which a session MaxHQ runs can dismiss.
const Card = ({ item }: { item: FeedCard }) => {
	const { agent, vendor, device, store, readOnly } = useFeed();
	const event = useView((s) => s.view.tables.attention.get(item.attention));
	const changes = useStore(store, (s) => cardChanges(s, item));
	const home = useView((s) => answerPlace(s.view, agent)?.device ?? null);
	const blocked = useView((s) => dismissBlocked(s.view, home));
	const lasting = useLetsPhone(home);
	return (
		<AttentionCard
			prompt={promptOfItem(item, event)}
			vendor={vendor}
			place={device}
			changes={changes}
			dismiss={readOnly ? undefined : { blocked }}
			lasting={lasting}
			readOnly={readOnly}
		/>
	);
};

// An action the agent asked you to do, with the clocks of its event while it's open.
const Action = ({ item }: { item: ActionItem }) => {
	const { agent, vendor, readOnly } = useFeed();
	const event = useView((s) => s.view.tables.attention.get(item.attention));
	return (
		<ActionCard
			data={actionOfItem(item, event)}
			agent={agent}
			vendor={vendor}
			readOnly={readOnly}
		/>
	);
};

// The return type leaves out undefined, so a kind with no case here fails the
// typecheck instead of drawing an empty space.
const Body = ({ item }: { item: TimelineItem }): ReactElement => {
	switch (item.kind) {
		case "user_message":
			return <UserMessage item={item} />;
		case "assistant_message":
			return <AssistantMessage item={item} />;
		case "reasoning":
			return <Reasoning item={item} />;
		case "command":
			return <CommandRow item={item} />;
		case "file_change":
			return <FileChangeRow item={item} />;
		case "file_read":
			return <FileReadRow item={item} />;
		case "search":
			return <SearchRow item={item} />;
		case "web":
			return <WebRow item={item} />;
		case "tool_call":
			return <ToolCallRow item={item} />;
		case "subagent":
			return <SubAgentCard item={item} />;
		case "plan":
			return <PlanCard item={item} />;
		case "todos":
			return <TodosCard item={item} />;
		case "approval":
		case "question":
			return <Card item={item} />;
		case "action":
			return <Action item={item} />;
		case "error":
			return <ErrorRow item={item} />;
		case "limit_wait":
			return <LimitWaitCard item={item} />;
		case "compaction":
			return <CompactionRow item={item} />;
		case "interrupted":
			return <InterruptedRow />;
		case "turn_summary":
			return <TurnSummaryRow item={item} />;
		case "notice":
			return <NoticeRow item={item} />;
		case "handoff":
			return <HandoffRow item={item} />;
		case "routed":
			return <RoutedRow item={item} />;
		case "new_session":
			return <NewSessionRow />;
		case "fork":
			return <ForkRow item={item} />;
		case "rewind":
			return <RewindRow item={item} />;
		case "agent_attachments":
			return <AgentAttachments item={item} />;
		case "agent_update":
			return <AgentUpdate item={item} />;
		case "agent_opened_file":
			return <OpenedFileRow item={item} />;
		case "agent_visual":
			return <VisualRow item={item} />;
		case "user_run":
			return <UserRunRow item={item} />;
		case "user_session":
			return <UserSessionRows item={item} />;
		case "dispatcher_action":
		case "dispatcher_step":
			return <DispatcherChange item={item} />;
		case "unknown":
			return <UnknownRow item={item} />;
	}
};

/** One item of the feed around it, by ID, marked when `goal` names it. */
export const FeedItem = memo(
	({
		id,
		gap,
		goal,
		told,
		end = id,
	}: {
		id: string;
		gap: number;
		goal?: StoreApi<FeedGoal>;
		/** Whether a fold already says how long the turn this sums up took. */
		told?: boolean;
		/** The turn's last row, when that folded and this is the last one left. */
		end?: string;
	}) => {
		useI18n();
		const { store } = useFeed();
		const item = useStore(store, (s) => s.items.get(id));
		if (!item) return null;
		// A reply that ended up with nothing to say.
		if (item.kind === "assistant_message" && item.text === "" && !item.streaming) return null;
		// The agent asking for an action shows as the action's card.
		if (isActionCall(item)) return null;
		const body =
			item.kind === "turn_summary" ? (
				<TurnSummaryRow item={item} told={told} />
			) : (
				<Body item={item} />
			);
		return (
			// The space sits outside the find mark, which reaches past the row.
			<View style={{ marginTop: gap }}>
				{goal ? (
					<FoundRow goal={goal} id={id}>
						{body}
					</FoundRow>
				) : (
					body
				)}
				{item.kind === "turn_summary" ? null : <TurnEnd id={end} />}
			</View>
		);
	}
);
FeedItem.displayName = "FeedItem";
