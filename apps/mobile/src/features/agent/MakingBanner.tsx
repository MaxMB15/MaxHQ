// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Over the composer of an agent whose move makes a place first, as the
// desktop has it: what's made and where, how far it is, and Stop, which calls
// the move off. One that ended says why until you dismiss it.

import { StyleSheet, View } from "react-native";

import { makingHome, makingLine } from "@maxhq/shared/agent-access/move-place";
import { useSend } from "@maxhq/shared/agent-view/answer";
import type { AgentId } from "@maxhq/shared/bindings";
import { useI18n } from "@maxhq/shared/i18n";

import { useServices, useSteadyView } from "../../services";
import { color } from "../../theme";
import { BannerBar, BannerCard } from "../../ui/BannerCard";
import { Button } from "../../ui/Button";

/** The place being made for a move of `agent`, or nothing when none is. */
export const MakingBanner = ({ agent }: { agent: AgentId }) => {
	const { t } = useI18n();
	const { source } = useServices();
	const view = useSteadyView();
	const line = makingLine(view, agent);
	const home = makingHome(view, agent);
	const [state, send] = useSend((key: string) => source.stopMaking(home ?? "", key));
	if (!line || home === null) return null;
	return (
		<BannerBar>
			<BannerCard
				label={line.title}
				title={line.title}
				body={state.state === "failed" ? state.message : line.detail}
				live
				foot={
					<Button
						label={line.ended ? t("Dismiss") : t("Stop")}
						small
						disabled={state.state === "sending"}
						onPress={() => send(line.key)}
					/>
				}
			>
				{line.percent !== null ? (
					<View
						style={styles.track}
						accessibilityRole="progressbar"
						accessibilityValue={{ min: 0, max: 100, now: line.percent }}
					>
						<View style={[styles.fill, { width: `${line.percent}%` }]} />
					</View>
				) : null}
			</BannerCard>
		</BannerBar>
	);
};

const styles = StyleSheet.create({
	track: {
		height: 4,
		borderRadius: 2,
		overflow: "hidden",
		backgroundColor: color.input,
	},
	fill: { height: 4, backgroundColor: color.primary },
});
