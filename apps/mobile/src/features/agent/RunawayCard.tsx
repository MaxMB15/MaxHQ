// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Over the composer while one of the agent's processes runs away: it holds
// most of the memory while memory is short, it has kept more than 4 cores
// busy, or it stays busy after the turn ended. Nothing stops on its own:
// Stop it asks first and ends that one process, and Let it run stops the
// asking for it. Either hides the card here at once; a refusal from the
// device shows on it instead.

import { useI18n } from "@maxhq/shared/i18n";

import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { processKey, runawayText } from "@maxhq/shared/agent-limits/usage";
import { agentDevice } from "@maxhq/shared/agent-view/move-agent";
import type { Agent, AgentUsage, Runaway } from "@maxhq/shared/bindings";
import { useNow } from "@maxhq/shared/lib/clock";

import { useServices, useView } from "../../services";
import { color, radius, size } from "../../theme";
import { Button } from "../../ui/Button";
import { confirm } from "../../ui/choose";
import { letRun, stopProcess, stopProcessQuestion } from "./limits";

const keyOf = (runaway: Runaway): string => `${runaway.kind}:${processKey(runaway.process)}`;

const Card = ({
	agent,
	usage,
	runaway,
	othersWait,
	now,
	onDone,
}: {
	agent: Agent;
	usage: AgentUsage;
	runaway: Runaway;
	othersWait: boolean;
	now: number;
	onDone: () => void;
}) => {
	const { t } = useI18n();
	const { source } = useServices();
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<string | null>(null);
	const { title, body } = runawayText(agent.title, usage, runaway, now, othersWait);
	const { name } = runaway.process;

	const act = async (run: () => Promise<string | null>) => {
		setBusy(true);
		setFailure(null);
		const why = await run();
		setBusy(false);
		if (why === null) onDone();
		else setFailure(why);
	};
	return (
		<View style={styles.box} accessibilityLabel={title}>
			<Text style={styles.title}>{title}</Text>
			<Text style={styles.body}>{body}</Text>
			{failure !== null ? (
				<Text style={styles.failed} accessibilityRole="alert">
					{failure}
				</Text>
			) : null}
			<View style={styles.actions}>
				<Button
					label={t("Let it run")}
					small
					disabled={busy}
					onPress={() => void act(() => letRun(source, agent, runaway.process))}
				/>
				<Button
					label={t("Stop it")}
					hint={t("Stop {{name}}", { name })}
					tone="danger"
					small
					disabled={busy}
					onPress={() =>
						confirm(
							stopProcessQuestion(name),
							t("Stop"),
							() => void act(() => stopProcess(source, agent, runaway.process))
						)
					}
				/>
			</View>
		</View>
	);
};

export const RunawayCard = ({ agent }: { agent: Agent }) => {
	const now = useNow(30_000);
	const [done, setDone] = useState<ReadonlySet<string>>(new Set());
	const othersWait = useView((s) => {
		const device = agentDevice(s.view, agent);
		return device !== null && (s.view.tables.device.get(device)?.limits?.waiting ?? 0) > 0;
	});
	const usage = agent.usage;
	const open = (usage?.runaways ?? []).filter((runaway) => !done.has(keyOf(runaway)));
	if (!usage || open.length === 0) return null;
	return (
		<View style={styles.bar}>
			{open.map((runaway) => (
				<Card
					key={keyOf(runaway)}
					agent={agent}
					usage={usage}
					runaway={runaway}
					othersWait={othersWait}
					now={now}
					onDone={() => setDone((was) => new Set(was).add(keyOf(runaway)))}
				/>
			))}
		</View>
	);
};

const styles = StyleSheet.create({
	bar: { backgroundColor: color.background, paddingHorizontal: 10, paddingVertical: 8, gap: 8 },
	box: {
		borderColor: color.input,
		borderWidth: StyleSheet.hairlineWidth,
		borderRadius: radius.lg,
		backgroundColor: color.card,
		padding: 12,
		gap: 6,
	},
	title: { color: color.foregroundStrong, fontSize: size.small, fontWeight: "600" },
	body: { color: color.mutedForeground, fontSize: size.meta, lineHeight: 17 },
	failed: { color: color.errorText, fontSize: size.meta },
	actions: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
});
