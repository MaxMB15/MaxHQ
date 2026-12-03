// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What an agent's access page shows: what its grant reaches, from the
// permissions the phone read, and who reaches the agent from the other
// side. maxd takes a grant's reach, picks and Start agents only from the
// Mac, so the page shows them, and the phone revokes the grant or takes
// back control given with a pill.

import { t } from "@maxhq/shared/i18n";

import {
	countedPicks,
	expiresLine,
	grantReach,
	levelLabel,
	levelOf,
	pickName,
	reachesAll,
	reachLabel,
	reachRowLine,
	startsLine,
	whoReaches,
	wideLine,
} from "@maxhq/shared/agent-access/reach-lines";
import type { Agent, Permission, Timestamp } from "@maxhq/shared/bindings";
import { formatWhen, sentence } from "@maxhq/shared/status/format";
import type { ViewState } from "@maxhq/shared/view/replica";
import { actorName } from "@maxhq/shared/view/select";

import { deviceOfAgent, type TakeBackOf, takeBackQuestion } from "./control-chips";

/** One row of an access list, with Take back when control came from a pill. */
export type AccessRow = {
	readonly key: string;
	readonly name: string;
	/** Its level and how it came: "Control · From your message, 10:42". */
	readonly line: string;
	readonly takeBack: TakeBackOf | null;
};

/** What an agent's grant reaches, as its page shows it. */
export type HeldAccess = {
	/** Its own, Picked or All on its devices. */
	readonly reach: string;
	/** What a grant at All lets it do, and that it came before reach, or null. */
	readonly banner: string | null;
	readonly starts: string;
	readonly expires: string;
	/** The picks that count, those from pills whatever the reach. */
	readonly picks: readonly AccessRow[];
};

/** The grant `agent` holds, in words. */
export const heldAccess = (
	view: ViewState,
	agent: Agent,
	held: Permission,
	now: Timestamp
): HeldAccess => {
	const wide = reachesAll(held) ? wideLine(view, held) : null;
	return {
		reach: reachLabel(grantReach(held)),
		banner:
			wide !== null && held.reach == null
				? `${wide} ${t("It was made before you could narrow it.")}`
				: wide,
		starts: startsLine(view, held),
		expires: expiresLine(held, now),
		picks: countedPicks(held).map((pick, index) => {
			const name = pickName(view, pick);
			const level = levelLabel(levelOf(pick));
			const target = pick.target;
			const how = pick.pill
				? t("From your message, {{time}}", { time: formatWhen(pick.pill.at, now) })
				: target.type === "project"
					? t("Project")
					: null;
			return {
				key: target.type === "agent" ? target.agent : `${target.project}#${index}`,
				name,
				line: how ? `${level} · ${how}` : level,
				takeBack:
					pick.pill && target.type === "agent"
						? {
								question: takeBackQuestion(agent.title || t("This agent"), name),
								holder: agent.id,
								holderDevice: deviceOfAgent(view, agent.id),
								target: target.agent,
								targetDevice: target.device,
							}
						: null,
			};
		}),
	};
};

/** Who can reach `agent`, each with how, and Take back for a pill's control. */
export const reachedBy = (
	view: ViewState,
	permissions: readonly Permission[],
	agent: Agent,
	now: Timestamp
): AccessRow[] =>
	whoReaches(view, permissions, agent).map((row) => {
		const name = sentence(actorName(view, row.holder));
		return {
			key: row.permission,
			name,
			line: reachRowLine(view, row, agent, now),
			takeBack: row.pill
				? {
						question: takeBackQuestion(name, agent.title || t("This agent")),
						holder: row.pill.holder,
						holderDevice: deviceOfAgent(view, row.pill.holder),
						target: agent.id,
						targetDevice: row.pill.target_device,
					}
				: null,
		};
	});
