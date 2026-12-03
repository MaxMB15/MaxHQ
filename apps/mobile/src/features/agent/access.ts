// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What an agent's access page shows: what its grant reaches, from the
// permissions the phone read, and who reaches the agent from the other
// side. maxd takes a grant's reach, picks and Start agents only from the
// Mac, so the page shows them, and the phone revokes the grant or takes
// back control given with a pill.

import { t } from "@maxhq/shared/i18n";

import {
	activePicks,
	agentName,
	expiresLine,
	holderName,
	isWide,
	levelWord,
	pickLevel,
	pickTitle,
	reacherLine,
	reachersOf,
	reachWord,
	startsLine,
	wideWarning,
} from "@maxhq/shared/agent-access/grant";
import type { Agent, Permission, Timestamp } from "@maxhq/shared/bindings";
import { formatWhen } from "@maxhq/shared/status/format";
import type { ViewState } from "@maxhq/shared/view/replica";

import { type TakeBackOf, takeBackQuestion } from "./control-chips";

/** One row of an access list, with Take back when control came from a pill. */
export type AccessRow = {
	readonly key: string;
	readonly name: string;
	/** Its level and how it came: "Can control · from your message, 10:42". */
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
): HeldAccess => ({
	reach: reachWord(held),
	banner: isWide(held) ? wideWarning(view, held, holderName(view, held.holder, []), "mac") : null,
	starts: startsLine(view, held),
	expires: expiresLine(held, now),
	picks: activePicks(held).map((pick, index) => {
		const name = pickTitle(view, pick.target);
		const level = levelWord(pickLevel(pick));
		const target = pick.target;
		const how = pick.pill
			? t("from your message, {{when}}", { when: formatWhen(pick.pill.at, now) })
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
							question: takeBackQuestion(agentName(view, agent.id), name),
							grant: {
								holder: agent.id,
								target: target.agent,
								target_device: target.device,
							},
						}
					: null,
		};
	}),
});

/** Who can reach `agent`, each with how, and Take back for a pill's control. */
export const reachedBy = (
	view: ViewState,
	permissions: readonly Permission[],
	agent: Agent,
	now: Timestamp
): AccessRow[] =>
	reachersOf(view, permissions, agent, now).map((row) => ({
		key: row.key,
		name: row.name,
		line: reacherLine(row),
		takeBack: row.control
			? {
					question: takeBackQuestion(row.name, agentName(view, agent.id)),
					grant: row.control,
				}
			: null,
	}));
