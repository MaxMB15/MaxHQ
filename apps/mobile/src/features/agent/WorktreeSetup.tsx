// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Over the composer, what the setup command of an agent's worktree does, as
// the desktop says it. While it runs, Start now lets the agent go ahead,
// once the Mac's Let this phone do everything switch is on. After one that
// failed it says so until you dismiss it. Either way, Show output goes to
// the command's card in the conversation.

import { useI18n } from "@maxhq/shared/i18n";

import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { startNowFor } from "@maxhq/shared/agent-limits/actions";
import { agentDevice } from "@maxhq/shared/agent-view/move-agent";
import { createDismissedSetups, useSetupLook } from "@maxhq/shared/agent-view/use-setup";
import { setupText } from "@maxhq/shared/agent-view/worktree-setup";
import type { Agent, ItemId } from "@maxhq/shared/bindings";
import type { TimelineStore } from "@maxhq/shared/timeline/store";

import { documentStorage } from "../../platform/storage";
import { useServices, useView } from "../../services";
import { color, radius, size } from "../../theme";
import { Button } from "../../ui/Button";
import { Spinner } from "../../ui/Dot";
import { CircleAlert } from "../../ui/glyphs";
import { useLetsPhone } from "../phone/everything";

const setups = createDismissedSetups(documentStorage("dismissed-setups.json"));

/** The line for `agent`, or nothing while there's nothing to say. */
export const WorktreeSetup = ({
	agent,
	timeline,
	onShow,
}: {
	agent: Agent;
	timeline: TimelineStore;
	/** Goes to the command's card in the conversation. */
	onShow: (card: ItemId) => void;
}) => {
	const { t } = useI18n();
	const { source, view } = useServices();
	const look = useSetupLook(view, timeline, agent, setups);
	const lets = useLetsPhone(useView((s) => agentDevice(s.view, agent)));
	const [starting, setStarting] = useState(false);
	const [failure, setFailure] = useState<string | null>(null);
	if (look === null) return null;
	const { card } = look;
	const running = look.state === "running";

	const start = async () => {
		setStarting(true);
		setFailure(null);
		setFailure(await startNowFor(source, agent.id));
		setStarting(false);
	};
	return (
		<View style={styles.bar}>
			<View style={styles.strip}>
				<View style={styles.words}>
					<View style={styles.mark}>
						{running ? (
							<Spinner size={11} />
						) : (
							<CircleAlert size={13} strokeWidth={2.2} color={color.busyText} />
						)}
					</View>
					<Text accessibilityLiveRegion="polite" numberOfLines={3} style={styles.text}>
						{setupText(look)}
					</Text>
				</View>
				<View style={styles.actions}>
					{card !== null ? (
						<Button label={t("Show output")} small onPress={() => onShow(card)} />
					) : null}
					{running && lets ? (
						<Button
							label={t("Start now")}
							hint={t(
								"The agent starts without waiting. The setup command keeps running."
							)}
							small
							disabled={starting}
							onPress={() => void start()}
						/>
					) : null}
					{!running && card !== null ? (
						<Button label={t("Dismiss")} small onPress={() => setups.dismiss(card)} />
					) : null}
				</View>
				{failure !== null ? (
					<Text accessibilityRole="alert" style={styles.failure}>
						{failure}
					</Text>
				) : null}
			</View>
		</View>
	);
};

const styles = StyleSheet.create({
	bar: { backgroundColor: color.background, paddingHorizontal: 10, paddingTop: 8 },
	strip: {
		gap: 8,
		paddingHorizontal: 12,
		paddingVertical: 10,
		borderRadius: radius.lg,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.input,
		backgroundColor: color.card,
	},
	words: { flexDirection: "row", gap: 8 },
	mark: { height: 17, justifyContent: "center" },
	text: { flex: 1, color: color.secondaryForeground, fontSize: size.meta, lineHeight: 17 },
	actions: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 },
	failure: { color: color.errorText, fontSize: size.meta },
});
