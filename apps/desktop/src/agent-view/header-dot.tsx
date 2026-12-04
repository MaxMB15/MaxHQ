// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The header's activity dot. While the agent waits on something, or is
// done but left something running, a click opens the Running list.

import type { Agent, Timestamp } from "@maxhq/shared/bindings";
import { t } from "@maxhq/shared/i18n";
import { servingOf, waitOf } from "@maxhq/shared/status/running";
import type { ViewState } from "@maxhq/shared/view/replica";

import { AgentActivityDot } from "@/components/status/agent-dots";

export const HeaderActivityDot = ({
	agent,
	view,
	now,
	onShowRunning,
}: {
	agent: Agent;
	view: ViewState;
	now: Timestamp;
	/** Opens the Running list, when the header has one. */
	onShowRunning?: () => void;
}) => {
	const dot = <AgentActivityDot agent={agent} view={view} now={now} />;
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
