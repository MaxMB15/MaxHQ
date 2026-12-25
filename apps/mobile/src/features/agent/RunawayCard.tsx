// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Over the composer while one of the agent's processes runs away: it holds
// most of the memory while memory is short, it has kept more than 4 cores
// busy, or it stays busy after the turn ended. Nothing stops on its own:
// Stop asks first and ends that one process, and Let it run stops the
// asking for it. Either hides the card here at once; a refusal from the
// device shows on it instead. Both wait for the Mac's Let this phone do
// everything switch, and stay hidden while it's off.

import { useI18n } from "@maxhq/shared/i18n";

import { useState } from "react";

import { letProcessRunFor, stopProcessFor } from "@maxhq/shared/agent-limits/actions";
import { processKey, runawayText } from "@maxhq/shared/agent-limits/usage";
import { agentDevice } from "@maxhq/shared/agent-view/move-agent";
import type { Agent, AgentUsage, Runaway } from "@maxhq/shared/bindings";
import { useNow } from "@maxhq/shared/lib/clock";

import { useServices, useView } from "../../services";
import { BannerBar, BannerCard } from "../../ui/BannerCard";
import { Button } from "../../ui/Button";
import { NeedsSwitch, useLetsPhone } from "../phone/everything";
import { askToStop } from "./stop";

const keyOf = (runaway: Runaway): string => `${runaway.kind}:${processKey(runaway.process)}`;

const Card = ({
	agent,
	usage,
	runaway,
	othersWait,
	now,
	lets,
	onDone,
}: {
	agent: Agent;
	usage: AgentUsage;
	runaway: Runaway;
	othersWait: boolean;
	now: number;
	/** Whether the device takes this phone's Stop and Let it run. */
	lets: boolean;
	onDone: () => void;
}) => {
	const { t } = useI18n();
	const { source } = useServices();
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<string | null>(null);
	const { title, body } = runawayText(agent.title, usage, runaway, now, othersWait);
	const process = { ...runaway.process, after_turn: runaway.kind === "leftover" || undefined };

	const act = async (run: () => Promise<string | null>) => {
		setBusy(true);
		setFailure(null);
		const why = await run();
		setBusy(false);
		if (why === null) onDone();
		else setFailure(why);
	};
	return (
		<BannerCard
			label={title}
			title={title}
			body={body}
			failure={failure}
			actions={
				lets ? (
					<>
						<Button
							label={t("Let it run")}
							small
							disabled={busy}
							onPress={() =>
								void act(() => letProcessRunFor(source, agent.id, runaway.process))
							}
						/>
						<Button
							label={t("Stop")}
							hint={t("Stop {{name}}", { name: process.name })}
							tone="danger"
							small
							disabled={busy}
							onPress={() =>
								askToStop(
									agent,
									process,
									() => void act(() => stopProcessFor(source, agent.id, process))
								)
							}
						/>
					</>
				) : null
			}
			foot={lets ? null : <NeedsSwitch />}
		/>
	);
};

export const RunawayCard = ({ agent }: { agent: Agent }) => {
	const now = useNow(30_000);
	const [done, setDone] = useState<ReadonlySet<string>>(new Set());
	const device = useView((s) => agentDevice(s.view, agent));
	const lets = useLetsPhone(device);
	const othersWait = useView(
		(s) => device !== null && (s.view.tables.device.get(device)?.limits?.waiting ?? 0) > 0
	);
	const usage = agent.usage;
	const open = (usage?.runaways ?? []).filter((runaway) => !done.has(keyOf(runaway)));
	if (!usage || open.length === 0) return null;
	return (
		<BannerBar>
			{open.map((runaway) => (
				<Card
					key={keyOf(runaway)}
					agent={agent}
					usage={usage}
					runaway={runaway}
					othersWait={othersWait}
					now={now}
					lets={lets}
					onDone={() => setDone((was) => new Set(was).add(keyOf(runaway)))}
				/>
			))}
		</BannerBar>
	);
};
