// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Over the composer while the agent's next turn waits for memory: its place
// in line and how much has to free up, with Start now, which starts it past
// the line, once the Mac's Let this phone do everything switch is on. A
// refusal from the device shows under it.

import { useI18n } from "@maxhq/shared/i18n";

import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { startNowFor } from "@maxhq/shared/agent-limits/actions";
import { waitingText } from "@maxhq/shared/agent-limits/usage";
import { agentDevice } from "@maxhq/shared/agent-view/move-agent";
import type { Agent } from "@maxhq/shared/bindings";

import { useServices, useView } from "../../services";
import { color, radius, size, tint } from "../../theme";
import { Button } from "../../ui/Button";
import { useLetsPhone } from "../phone/everything";

export const MemoryStrip = ({ agent }: { agent: Agent }) => {
	const { t } = useI18n();
	const { source } = useServices();
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<string | null>(null);
	const lets = useLetsPhone(useView((s) => agentDevice(s.view, agent)));
	const wait = agent.usage?.waiting;
	if (!wait) return null;

	const start = async () => {
		setBusy(true);
		setFailure(null);
		setFailure(await startNowFor(source, agent.id));
		setBusy(false);
	};
	return (
		<View style={styles.strip}>
			<View style={styles.row}>
				<Text accessibilityLiveRegion="polite" style={styles.text}>
					{waitingText(wait)}
				</Text>
				{lets ? (
					<Button
						label={t("Start now")}
						small
						disabled={busy}
						onPress={() => void start()}
					/>
				) : null}
			</View>
			{failure !== null ? (
				<Text accessibilityRole="alert" style={styles.failure}>
					{failure}
				</Text>
			) : null}
		</View>
	);
};

const styles = StyleSheet.create({
	strip: {
		borderRadius: radius.lg,
		backgroundColor: tint(color.busy, 0.12),
		paddingHorizontal: 12,
		paddingVertical: 8,
		gap: 4,
	},
	row: { flexDirection: "row", alignItems: "center", gap: 10 },
	text: { flex: 1, color: color.busyText, fontSize: size.meta, lineHeight: 17 },
	failure: { color: color.errorText, fontSize: size.meta },
});
