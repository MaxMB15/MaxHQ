// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// An agent's two dots with their hovers, and a device's dot with its hover.
// Each reads what its card needs from the view, so a row only passes the
// agent or the device. A row that redraws only when what it shows changes
// passes a way to read the latest view, so an open card still follows every
// change.

import { useNowKept } from "@/app/kept";
import type { Agent, Timestamp } from "@maxhq/shared/bindings";
import { agentKindLabel } from "@maxhq/shared/local-models/select";
import {
	type ActivityLook,
	activityCard,
	agentLook,
	agentStatusText,
} from "@maxhq/shared/status/activity";
import {
	type LinkContext,
	agentConnection,
	agentConnectionLook,
	deviceConnection,
	deviceLook,
} from "@maxhq/shared/status/connection";
import { agentLinkContext, attentionOf, childrenOf } from "@maxhq/shared/view/select";
import type { ViewState } from "@maxhq/shared/view/replica";

import { computerOnline } from "@/lib/online";

import { ActivityDot, ConnectionDot, type ConnectionDotSize } from "./dots";
import { StatusHover } from "./status-hover";

/** The view, or a way to read the latest one when a card is built. */
type ViewSource = ViewState | (() => ViewState);

const read = (source: ViewSource): ViewState => (typeof source === "function" ? source() : source);

/** A link's context with this computer's network as it is when the hover opens. */
const withOwnNetwork = <T extends LinkContext | undefined>(ctx: T): T =>
	ctx === undefined ? ctx : { ...ctx, computerOnline: computerOnline() };

/** The activity dot for an agent, with its hover. */
export const AgentActivityDot = ({
	agent,
	view,
	now,
	className,
}: {
	agent: Agent;
	view: ViewSource;
	now: Timestamp;
	className?: string;
}) => (
	<ActivityDotHover
		agent={agent}
		view={view}
		look={agentLook(agent, now)}
		label={agentStatusText(agent, now)}
		className={className}
	/>
);

type DotWords = { readonly look: ActivityLook; readonly label: string };

const sameWords = (a: DotWords, b: DotWords) => a.look === b.look && a.label === b.label;

/**
 * The activity dot for an agent, on a clock that moves every `every` ms.
 * It renders when its look or words change, not on every tick, so a row
 * that holds it needn't take the time.
 */
export const ClockedActivityDot = ({
	agent,
	view,
	every,
	className,
}: {
	agent: Agent;
	view: ViewSource;
	every: number;
	className?: string;
}) => {
	const { look, label } = useNowKept(
		every,
		(now) => ({ look: agentLook(agent, now), label: agentStatusText(agent, now) }),
		sameWords
	);
	return (
		<ActivityDotHover
			agent={agent}
			view={view}
			look={look}
			label={label}
			className={className}
		/>
	);
};

const ActivityDotHover = ({
	agent,
	view,
	look,
	label,
	className,
}: {
	agent: Agent;
	view: ViewSource;
	look: ActivityLook;
	label: string;
	className?: string;
}) => {
	return (
		<StatusHover
			className={className}
			dot={<ActivityDot look={look} decorative />}
			card={(at) => {
				const latest = read(view);
				const shown = latest.tables.agent.get(agent.id) ?? agent;
				return activityCard({
					agent: shown,
					account: shown.account ? latest.tables.account.get(shown.account) : undefined,
					localLabel: agentKindLabel(latest, shown),
					servers: latest.tables.model_server,
					attention: attentionOf(latest, shown),
					children: childrenOf(latest, shown.id),
					now: at,
				});
			}}
		>
			<ActivityDot look={look} label={label} />
		</StatusHover>
	);
};

/** The connection dot for an agent, with its hover. */
export const AgentConnectionDot = ({
	agent,
	view,
	size = 6,
}: {
	agent: Agent;
	view: ViewSource;
	size?: ConnectionDotSize;
}) => {
	const look = agentConnectionLook(agent, agentLinkContext(read(view), agent));
	return (
		<StatusHover
			dot={<ConnectionDot look={look} size={10} decorative />}
			card={(at) =>
				agentConnection(agent, withOwnNetwork(agentLinkContext(read(view), agent)), at).card
			}
		>
			<ConnectionDot look={look} size={size} />
		</StatusHover>
	);
};

/** The connection dot for a device, with its hover. */
export const DeviceConnectionDot = ({
	ctx,
	size = 10,
}: {
	ctx: LinkContext;
	size?: ConnectionDotSize;
}) => {
	const look = deviceLook(ctx);
	return (
		<StatusHover
			dot={<ConnectionDot look={look} size={10} decorative />}
			card={(at) => deviceConnection(withOwnNetwork(ctx), at).card}
		>
			<ConnectionDot look={look} size={size} />
		</StatusHover>
	);
};
