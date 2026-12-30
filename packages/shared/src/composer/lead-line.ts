// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Where a message written in a sub-agent's pane goes. A sub-agent runs in
// its lead's session. One whose CLI can reach it reads the message itself,
// at its next step, and needs no line. Any other takes none, so maxd hands
// each one to the lead at the top of its tree. The composer says so in a
// line that links to the lead, and the message shows there, so for a moment
// after a send the line says it went.

import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";

import { rootLead } from "../agent-view/outside";
import type { Agent, AgentId } from "../bindings";
import { t } from "../i18n";
import { useNote } from "../lib/use-note";
import type { ViewStore } from "../view/store";

/** The lead a sub-agent's messages go to. */
export type MessageLead = { readonly id: AgentId; readonly title: string };

/** The lead a message to `agent` goes to, or null when `agent` takes it itself. */
export const messageLead = (
	agents: ReadonlyMap<string, Agent>,
	agent: Agent
): MessageLead | null => {
	const itself = agent.parent === null || agent.takes_messages === true;
	const lead = itself ? null : rootLead(agents, agent);
	return lead && { id: lead.id, title: lead.title };
};

// Stands for the lead's name in the line, which the views draw as a link.
const NAME = "\uFFFC";

/** The line in a sub-agent's composer: the lead's name, and the words before and after it. */
export type LeadLine = {
	readonly lead: MessageLead;
	readonly before: string;
	readonly after: string;
};

/**
 * The line for `agent`'s composer, or null for one that takes its own
 * messages, and what to call once a message went. It reads only the lead's
 * ID and title from the view, so the lead's work doesn't redraw it.
 */
export const useLeadLine = (
	store: ViewStore,
	agent: Agent
): { readonly line: LeadLine | null; readonly onSent: () => void } => {
	const lead = useStore(
		store,
		useShallow((s) => messageLead(s.view.tables.agent, agent))
	);
	const { said, say } = useNote<AgentId>();
	const onSent = () => {
		if (lead)
			say(lead.id, {
				text: t("Sent to {{lead}}.", { lead: NAME }),
				error: false,
				passing: true,
			});
	};
	if (!lead) return { line: null, onSent };
	const text = said?.note.text ?? t("Goes to its lead, {{lead}}.", { lead: NAME });
	const [before = "", after = ""] = text.split(NAME);
	return { line: { lead, before, after }, onSent };
};
