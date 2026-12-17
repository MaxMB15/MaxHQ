// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The card this Mac opens about an agent on another device, as when that
// agent asks to move. Its device's timeline can't hold it, so it shows under
// the conversation, over the composer, and scrolls by itself when it's tall.

import { useMemo } from "react";

import { awayAskOf, awayItem } from "@maxhq/shared/agent-access/away-ask";
import type { AgentId } from "@maxhq/shared/bindings";

import { useView } from "@/app/services";

import { QuestionCard } from "./items/question";

/** The open question this Mac asks about `agent`, or nothing. Sits inside the agent's rows. */
export const AwayAskCard = ({ agent }: { agent: AgentId }) => {
	const event = useView((s) => awayAskOf(s.view, agent));
	const item = useMemo(() => (event ? awayItem(event) : null), [event]);
	if (!item) return null;
	return (
		<div className="max-h-[60%] shrink-0 overflow-y-auto px-7 pb-2">
			<div className="mx-auto max-w-[744px]">
				<QuestionCard key={item.id} item={item} />
			</div>
		</div>
	);
};
