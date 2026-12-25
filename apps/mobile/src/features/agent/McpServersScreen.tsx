// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The MCP servers an agent's CLI is set up with, from its details, as the
// desktop's agent menu lists them: each one's state, and for one that
// failed or needs a sign-in why, and the command that helps, to copy and
// run in a terminal where the agent runs. Restart CLI has the CLI try them
// again. Signing in to one needs that terminal, so the phone only says how.

import { useI18n } from "@maxhq/shared/i18n";

import { ScrollView, StyleSheet, Text, View } from "react-native";

import { mcpRows, type McpRow } from "@maxhq/shared/agent-view/mcp";

import type { ScreenProps } from "../../navigation";
import { useSteadyView } from "../../services";
import { color, size } from "../../theme";
import { CodeCard, CodeText, CopyButton } from "../../ui/CodeCard";
import { ConnectionBanner } from "../../ui/ConnectionBanner";
import { Header } from "../../ui/Header";
import { ListRow, ListSection } from "../../ui/ListSection";
import { Muted } from "../devices/section";
import { RestartCard } from "./AgentLimitsScreen";

const TONE: Readonly<Record<McpRow["tone"], string>> = {
	works: color.readyText,
	trouble: color.busyText,
	quiet: color.mutedForeground,
};

const Server = ({ row, first }: { row: McpRow; first: boolean }) => (
	<ListRow
		first={first}
		line={
			<>
				<Text selectable style={styles.name}>
					{row.name}
				</Text>
				<Text style={[styles.status, { color: TONE[row.tone] }]}>{row.status}</Text>
			</>
		}
	>
		{row.note ? (
			<Text selectable style={styles.note}>
				{row.note}
			</Text>
		) : null}
		{row.help ? (
			<CodeCard name={row.help.what} buttons={<CopyButton text={row.help.command} />}>
				<CodeText runs={[row.help.command]} />
			</CodeCard>
		) : null}
	</ListRow>
);

export const McpServersScreen = ({ navigation, route }: ScreenProps<"McpServers">) => {
	const { t } = useI18n();
	const view = useSteadyView();
	const agent = view.tables.agent.get(route.params.agent);
	const rows = agent ? mcpRows(view, agent, "phone") : [];
	return (
		<View style={styles.screen}>
			<Header
				title={t("MCP servers")}
				back={{ label: t("Back"), onPress: () => navigation.goBack() }}
				subtitle={
					agent ? (
						<Text numberOfLines={1} style={styles.subtitle}>
							{agent.title}
						</Text>
					) : undefined
				}
			/>
			<ConnectionBanner />
			<ScrollView contentContainerStyle={styles.content}>
				{agent ? null : <Muted>{t("This agent is gone.")}</Muted>}
				{rows.length > 0 ? (
					<ListSection>
						{rows.map((row, i) => (
							<Server key={row.key} row={row} first={i === 0} />
						))}
					</ListSection>
				) : null}
				{agent && rows.some((row) => row.tone === "trouble") ? (
					<RestartCard agent={agent} />
				) : null}
			</ScrollView>
		</View>
	);
};

const styles = StyleSheet.create({
	screen: { flex: 1, backgroundColor: color.background },
	content: { padding: 14, gap: 14, paddingBottom: 40 },
	subtitle: { color: color.mutedForeground, fontSize: size.meta, marginTop: 1 },
	name: { flex: 1, color: color.foreground, fontSize: size.small },
	status: { fontSize: size.meta },
	note: { color: color.mutedForeground, fontSize: size.meta },
});
