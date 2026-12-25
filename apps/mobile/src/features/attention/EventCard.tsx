// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A prompt's card from its event alone, for one the agent's feed has no card
// for: it isn't there yet, or another device asks it about the agent.

import { isAction } from "@maxhq/shared/actions/actions";
import { agentDevice } from "@maxhq/shared/agent-view/move-agent";
import type { Agent, AttentionEvent } from "@maxhq/shared/bindings";

import { useView } from "../../services";
import { useLetsPhone } from "../phone/everything";
import { ActionEventCard } from "./ActionCard";
import { AttentionCard } from "./AttentionCard";
import { promptWithoutCard } from "./prompt";

export const EventCard = ({
	event,
	agent,
	place,
}: {
	event: AttentionEvent;
	agent: Agent;
	/** The device the agent runs on, by name. */
	place: string;
}) => {
	const home = useView((s) => agentDevice(s.view, agent));
	// The device that takes the answer says what this phone may answer.
	const lasting = useLetsPhone(event.away?.home ?? home);
	return isAction(event) ? (
		<ActionEventCard event={event} agent={agent.id} vendor={agent.vendor} />
	) : (
		<AttentionCard
			prompt={promptWithoutCard(event)}
			vendor={agent.vendor}
			place={place}
			lasting={lasting}
			readOnly={agent.control === "observed"}
		/>
	);
};
