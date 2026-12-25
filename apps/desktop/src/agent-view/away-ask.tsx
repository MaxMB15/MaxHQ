// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The card this Mac opens about an agent on another device, as when that
// agent asks to move. Its device's timeline can't hold it, so it shows under
// the conversation, over the composer, and scrolls by itself when it's tall.
//
// Every other answer here names the feed's agent, so one to a card that
// closed still finds the agent's device. This one never does: only this Mac
// takes it, and the agent's device has no part in it.

import { useMemo } from "react";

import { awayAskOf, awayItem } from "@maxhq/shared/agent-access/away-ask";
import type { AgentId } from "@maxhq/shared/bindings";

import { useServices, useView } from "@/app/services";

import { RowProvider, useRow } from "@maxhq/shared/agent-view/context";
import { QuestionCard } from "./items/question";

/** The open question this Mac asks about `agent`, or nothing. Sits inside the agent's rows. */
export const AwayAskCard = ({ agent }: { agent: AgentId }) => {
	const event = useView((s) => awayAskOf(s.view, agent));
	const item = useMemo(() => (event ? awayItem(event) : null), [event]);
	const { source } = useServices();
	const row = useRow();
	const own = useMemo<typeof row>(
		() => ({
			...row,
			answer: (attention, value, refs) => source.answer(attention, value, refs),
		}),
		[row, source]
	);
	if (!item) return null;
	return (
		<div className="max-h-[calc(var(--conversation)*0.7)] shrink-0 overflow-y-auto px-7 pb-2">
			<div data-card={item.questions[0]?.text} className="mx-auto max-w-[744px] rounded-lg">
				<RowProvider value={own}>
					<QuestionCard key={item.id} item={item} />
				</RowProvider>
			</div>
		</div>
	);
};
