// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The bar under the Changes list: how the last git command goes, then one
// button for the next step, Commit, then Push, then Open PR, with the steps
// after it behind three dots. An open pull request of this branch shows its
// chip there. While comments wait to go in a message, their bar sits under
// this one and has the blue button, since what you ask for comes before a
// commit.

import { useI18n } from "@maxhq/shared/i18n";

import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useEffect, useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";

import type { AgentId, Changes } from "@maxhq/shared/bindings";
import { askText, type LeftStep, pushStep } from "@maxhq/shared/changes/git-form";
import { gitRunner } from "@maxhq/shared/changes/git-state";
import { agentTerms, pullOffer } from "@maxhq/shared/changes/pull-offer";
import type { ChangesReader } from "@maxhq/shared/changes/reader";
import { quoteInbox } from "@maxhq/shared/pills/quote-inbox";

import type { Screens } from "../../navigation";
import { useServices, useView } from "../../services";
import { color, size } from "../../theme";
import { Button } from "../../ui/Button";
import { showSheet } from "../../ui/choose";
import { IconButton } from "../../ui/Header";
import { More } from "../../ui/Icon";
import { NeedsSwitch, useLetsPhone } from "../phone/everything";
import { PullButton } from "../pulls/PullChips";
import { CommitSheet } from "./CommitSheet";
import { gitWorkIn, whenPushAgreed } from "./git";
import { PullSheet } from "./PullSheet";
import { RunStatus } from "./RunStatus";
import { barSteps, stepsSheet } from "./steps";
import { useAgentDevice } from "./use-changes";

export const GitBar = ({
	agent,
	reader,
	changes,
	over,
}: {
	agent: AgentId;
	reader: ChangesReader;
	/** The list that shows, or null while there's none. */
	changes: Changes | null;
	/** Whether the bar for comments sits under it. */
	over: boolean;
}) => {
	const { t } = useI18n();
	const insets = useSafeAreaInsets();
	const navigation = useNavigation<NativeStackNavigationProp<Screens>>();
	const work = gitWorkIn(useServices());
	const run = useStore(work.store, (s) => s.runs[agent] ?? null);
	const uncommitted = useStore(reader.store, (s) => s.uncommitted);
	const runner = useView(useShallow((s) => gitRunner(s.view, agent)));
	const record = useView((s) => s.view.tables.agent.get(agent));
	const terms = useView((s) => agentTerms(s.view, agent));
	const lets = useLetsPhone(useAgentDevice(agent));
	const [sheet, setSheet] = useState<"commit" | "pull" | null>(null);
	const running = run?.state === "running";

	// Each command that ends changed the checkout, or may have.
	const ended = run && (running ? run.before.length : run);
	useEffect(() => {
		if (ended) reader.refresh();
	}, [ended, reader]);

	const offer = useMemo(() => changes && pullOffer(changes, record), [changes, record]);
	const steps =
		changes && offer && !running
			? barSteps({ changes, uncommitted, offer, runner, lets, terms, run })
			: [];
	const [next, ...others] = steps;
	const open = offer?.kind === "open" && record ? offer.link.key : null;
	const { kind } = next?.step ?? {};
	const agentCan = runner.blocked !== undefined && runner.agentCan;
	const asks = agentCan && next?.stuck && kind !== "pull" ? kind : undefined;

	const start = (step: LeftStep) => {
		if (step.kind === "pull") return setSheet("pull");
		if (step.kind === "commit") {
			// A commit takes what isn't committed, so that's the list to pick from.
			reader.compare({ kind: "uncommitted" });
			return setSheet("commit");
		}
		const { plan } = step;
		if (!changes || runner.blocked !== undefined || plan.kind !== "ready") return;
		whenPushAgreed(plan, () =>
			work.run(agent, runner.agent, [pushStep(runner, changes, plan)])
		);
	};

	return (
		<>
			{run || next || open ? (
				<View style={[styles.bar, { paddingBottom: over ? 0 : insets.bottom }]}>
					{run ? (
						<RunStatus agent={agent} run={run} terms={terms} chip={open === null} />
					) : null}
					{next || (open && !running) ? (
						<View style={[styles.steps, run && styles.under]}>
							<View style={styles.row}>
								{open && record ? <PullButton agent={record} pull={open} /> : null}
								{next ? (
									<Button
										label={next.label}
										hint={next.hint}
										tone={over ? "secondary" : "primary"}
										grow={1}
										disabled={next.gated || next.stuck !== null}
										onPress={() => start(next.step)}
									/>
								) : null}
								{changes && others.length > 0 ? (
									<IconButton
										label={t("More")}
										onPress={() =>
											showSheet(stepsSheet(changes, others, start))
										}
									>
										<More />
									</IconButton>
								) : null}
							</View>
							{next?.stuck ? (
								<>
									<Text style={styles.stuck}>{next.stuck}</Text>
									{asks ? (
										<View style={styles.ask}>
											<Button
												small
												label={
													asks === "commit"
														? t("Ask the agent to commit")
														: t("Ask the agent to push")
												}
												onPress={() => {
													navigation.popTo("Agent", { agent });
													quoteInbox.sendText(agent, askText(asks), true);
												}}
											/>
										</View>
									) : null}
								</>
							) : next?.gated ? (
								<NeedsSwitch />
							) : null}
						</View>
					) : null}
				</View>
			) : null}
			<CommitSheet
				agent={agent}
				reader={reader}
				runner={runner}
				lets={lets}
				open={sheet === "commit"}
				onClose={() => setSheet(null)}
			/>
			<PullSheet
				pull={
					sheet === "pull" && changes && terms && offer?.kind === "offer"
						? { agent, changes, offer, terms, runner, uncommitted, lets }
						: null
				}
				onClose={() => setSheet(null)}
			/>
		</>
	);
};

const styles = StyleSheet.create({
	bar: {
		borderTopColor: color.border,
		borderTopWidth: StyleSheet.hairlineWidth,
		backgroundColor: color.background,
	},
	steps: { paddingHorizontal: 14, paddingVertical: 8 },
	under: { paddingTop: 0 },
	row: { flexDirection: "row", alignItems: "center", gap: 10 },
	ask: { marginTop: 8, alignItems: "flex-start" },
	stuck: { marginTop: 6, color: color.mutedForeground, fontSize: size.small },
});
