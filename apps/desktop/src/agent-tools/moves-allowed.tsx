// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The devices an agent may move itself to without asking, which you allow
// on the card of a move it asks for. Each row says what it covers and takes
// it back. The access sheet shows one agent's, and Settings every one.

import { useI18n } from "@maxhq/shared/i18n";

import { useState } from "react";

import { useServices, useSteadyView } from "@/app/services";
import { Label, SECONDARY } from "@/settings/controls";
import { agentName } from "@maxhq/shared/agent-access/grant";
import {
	allMovesAllowed,
	type MoveAllowed,
	moveAllowedHint,
	moveAllowedWhere,
	movesAllowed,
	takeBackMove,
} from "@maxhq/shared/agent-access/moves";
import type { AgentId } from "@maxhq/shared/bindings";

import { ReachRow } from "./reach-row";

/** The standing yeses of one agent, or of every agent without one named. */
export const useMovesAllowed = (agent: AgentId | null): readonly MoveAllowed[] => {
	const view = useSteadyView();
	return agent === null ? allMovesAllowed(view) : movesAllowed(view, agent);
};

/** The rows, each with Take back. Nothing while there are none. */
export const MovesAllowed = ({ agent }: { agent: AgentId | null }) => {
	const { t } = useI18n();
	const { source } = useServices();
	const view = useSteadyView();
	const rows = useMovesAllowed(agent);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	if (rows.length === 0 && error === null) return null;

	const takeBack = async (row: MoveAllowed) => {
		setBusy(true);
		setError(null);
		const failure = await takeBackMove(source, row);
		setBusy(false);
		setError(failure);
	};

	return (
		<section aria-label={t("Moves without asking")} className="flex flex-col gap-2">
			<Label>{t("Moves without asking")}</Label>
			<p className="text-[11.5px] text-muted-foreground">{moveAllowedHint()}</p>
			<ul className="flex flex-col gap-1.5">
				{rows.map((row) => {
					const name = agentName(view, row.right.agent.agent);
					return (
						<ReachRow
							key={`${row.home}-${row.right.agent.agent}-${row.right.to}`}
							title={agent === null ? name : row.device}
							detail={
								agent === null
									? t("May move to {{device}}", { device: row.device })
									: moveAllowedWhere(row)
							}
						>
							<button
								type="button"
								aria-label={t("Take back moving {{agent}} to {{device}}", {
									agent: name,
									device: row.device,
								})}
								className={SECONDARY}
								disabled={busy}
								onClick={() => void takeBack(row)}
							>
								{t("Take back")}
							</button>
						</ReachRow>
					);
				})}
			</ul>
			{error ? (
				<p role="alert" className="text-[11.5px] text-status-error-text">
					{error}
				</p>
			) : null}
		</section>
	);
};
