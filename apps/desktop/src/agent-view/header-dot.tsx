// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The header's activity dot. While the agent waits on something, or is
// done but left something running, a click opens the Running list.

import type { Agent } from "@maxhq/shared/bindings";
import { t } from "@maxhq/shared/i18n";
import { useNow } from "@maxhq/shared/lib/clock";
import { servingOf, waitOf } from "@maxhq/shared/status/running";

import { useServices } from "@/app/services";
import { AgentActivityDot } from "@/components/status/agent-dots";

export const HeaderActivityDot = ({
	agent,
	onShowRunning,
}: {
	agent: Agent;
	/** Opens the Running list, when the header has one. */
	onShowRunning?: () => void;
}) => {
	// The dot reads the clock itself, so a tick renders the dot, not the header.
	const now = useNow(1000);
	const store = useServices().view;
	// Its card shows the agent's context and last activity as they are then.
	const latest = () => store.getState().view;
	const dot = <AgentActivityDot agent={agent} view={latest} now={now} />;
	const runs = waitOf(agent, now) !== null || servingOf(agent, now) !== null;
	if (!onShowRunning || !runs) return dot;
	return (
		<button
			type="button"
			aria-label={t("Show what still runs")}
			onClick={onShowRunning}
			className="-m-1 inline-grid shrink-0 cursor-pointer place-items-center rounded-full p-1 outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring"
		>
			{dot}
		</button>
	);
};
