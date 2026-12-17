// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// An agent's access, from its More sheet: what its grant reaches, with a
// banner while it reaches every agent on its devices, its test devices and
// what you allowed it for a time where the device's maxd keeps them, and
// who can reach the agent. Where it may move without asking shows too, and
// the phone takes that back. maxd takes reach, picks, Start agents and test
// devices only from the Mac, so the phone shows them and says so; it
// revokes the grant and takes back control given with a pill.

import { useI18n } from "@maxhq/shared/i18n";

import { useEffect, useMemo, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useStore } from "zustand";

import { takesTestDevices } from "@maxhq/shared/agent-access/grant";
import {
	type MoveAllowed,
	moveAllowedHint,
	moveAllowedWhere,
	movesAllowed,
	takeBackMove,
} from "@maxhq/shared/agent-access/moves";
import { canAllow } from "@maxhq/shared/agent-tools/scope";
import type { Agent } from "@maxhq/shared/bindings";
import { useNow } from "@maxhq/shared/lib/clock";

import type { ScreenProps } from "../../navigation";
import { useServices, useView } from "../../services";
import { color, size, tint } from "../../theme";
import { Button } from "../../ui/Button";
import { Card, CardRow } from "../../ui/Card";
import { confirm } from "../../ui/choose";
import { ConnectionBanner } from "../../ui/ConnectionBanner";
import { Header } from "../../ui/Header";
import { CardBody } from "../devices/section";
import { tc } from "../macs/wording";
import { type AccessRow, heldAccess, heldTests, reachedBy } from "./access";
import { askRevoke } from "./AgentMore";
import { useTakeBack } from "./ControlChips";
import { heldPermission, loadPermissions, permissions } from "./permissions";
import { useShownTitle } from "./renames";

export const AgentAccessScreen = ({ navigation, route }: ScreenProps<"AgentAccess">) => {
	const { t } = useI18n();
	const agent = useView((s) => s.view.tables.agent.get(route.params.agent));
	const back = { label: t("Back"), onPress: () => navigation.goBack() };
	if (agent) return <Access agent={agent} back={back} />;
	return (
		<View style={styles.screen}>
			<Header title={t("Agent access")} back={back} />
			<Text style={styles.gone}>{t("This agent is gone.")}</Text>
		</View>
	);
};

/** Asks, then takes back that the agent may move without asking, holding why it didn't go. */
const useTakeBackMove = (agent: string) => {
	const { t } = useI18n();
	const { source } = useServices();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const ask = (row: MoveAllowed) =>
		confirm(
			{
				title: t("Take it back?"),
				detail: t("{{agent}} asks you again before it moves to {{device}}.", {
					agent,
					device: row.device,
				}),
			},
			t("Take back"),
			() => {
				setBusy(true);
				setError(null);
				void takeBackMove(source, row).then((reason) => {
					setBusy(false);
					setError(reason);
				});
			}
		);
	return { busy, error, ask };
};

/** Rows with Take back where control came from a pill. */
const Rows = ({
	rows,
	busy,
	onTakeBack,
}: {
	rows: readonly AccessRow[];
	busy: boolean;
	onTakeBack: (row: AccessRow) => void;
}) => {
	const { t } = useI18n();
	return rows.map((row) => (
		<CardRow key={row.key} label={row.name} note={row.line}>
			{row.takeBack ? (
				<Button
					label={t("Take back")}
					small
					disabled={busy}
					onPress={() => onTakeBack(row)}
				/>
			) : null}
		</CardRow>
	));
};

const Access = ({
	agent,
	back,
}: {
	agent: Agent;
	back: { label: string; onPress: () => void };
}) => {
	const { t } = useI18n();
	const { source } = useServices();
	const view = useView((s) => s.view);
	const list = useStore(permissions, (s) => s.list);
	const now = useNow(30_000);
	const title = useShownTitle(agent);
	const taking = useTakeBack();
	const moving = useTakeBackMove(title);
	const moves = useMemo(() => movesAllowed(view, agent.id), [view, agent.id]);
	useEffect(() => {
		void loadPermissions(permissions, source);
	}, [source]);

	const allows = canAllow(agent);
	const held = heldPermission(list, agent);
	const access = useMemo(
		() => (held ? heldAccess(view, agent, held, now) : null),
		[view, agent, held, now]
	);
	// A maxd from before the test devices mode keeps neither it nor timed rights.
	const tests = useMemo(
		() => (held && takesTestDevices(view, held.home) ? heldTests(view, held, now) : null),
		[view, held, now]
	);
	const reached = useMemo(
		() => (list ? reachedBy(view, list, agent, now) : null),
		[view, list, agent, now]
	);
	const takeBack = (row: AccessRow) => row.takeBack && taking.ask(row.takeBack);

	return (
		<View style={styles.screen}>
			<Header
				title={t("Agent access")}
				back={back}
				subtitle={
					<Text numberOfLines={1} style={styles.subtitle}>
						{title}
					</Text>
				}
			/>
			<ConnectionBanner />
			<ScrollView contentContainerStyle={styles.content}>
				{allows ? (
					<Card
						title={t("What it can reach")}
						note={tc("Change reach, picks and Start agents on the Mac.")}
					>
						{list === null ? (
							<CardRow label={t("Reading permissions")} />
						) : !held || !access ? (
							<CardRow label={tc("Not allowed. Allow it on the Mac.")} />
						) : (
							<>
								{access.banner ? (
									<CardBody>
										<Text style={styles.banner}>{access.banner}</Text>
									</CardBody>
								) : null}
								<CardRow label={t("Reach")}>
									<Text style={styles.value}>{access.reach}</Text>
								</CardRow>
								<CardRow label={t("Starts agents")}>
									<Text style={styles.value}>{access.starts}</Text>
								</CardRow>
								<CardRow label={t("Expires")}>
									<Text style={styles.value}>{access.expires}</Text>
								</CardRow>
								<Rows
									rows={access.picks}
									busy={taking.busy}
									onTakeBack={takeBack}
								/>
								<CardRow label={t("Revoke its permission")}>
									<Button
										label={t("Revoke")}
										tone="danger"
										small
										onPress={() => askRevoke(source, view, held)}
									/>
								</CardRow>
							</>
						)}
					</Card>
				) : null}
				{moves.length > 0 ? (
					<Card title={t("Moves without asking")} note={moveAllowedHint()}>
						{moves.map((row) => (
							<CardRow
								key={`${row.home}-${row.right.to}`}
								label={row.device}
								note={moveAllowedWhere(row)}
							>
								<Button
									label={t("Take back")}
									small
									disabled={moving.busy}
									onPress={() => moving.ask(row)}
								/>
							</CardRow>
						))}
					</Card>
				) : null}
				{allows && tests ? (
					<Card title={t("Test devices")} note={tc("Change test devices on the Mac.")}>
						<CardRow label={tests.mode} note={tests.hint} />
						{tests.kinds.map((kind) => (
							<CardRow key={kind.kind} label={kind.name} note={kind.hosts} />
						))}
					</Card>
				) : null}
				{allows && tests && tests.timed.length > 0 ? (
					<Card title={t("Allowed for a time")} note={tc("Remove one early on the Mac.")}>
						{tests.timed.map((row) => (
							<CardRow key={row.key} label={row.title}>
								<Text style={styles.value}>{row.detail}</Text>
							</CardRow>
						))}
					</Card>
				) : null}
				<Card title={t("Who can reach this agent")}>
					{reached === null ? (
						<CardRow label={t("Reading permissions")} />
					) : reached.length === 0 ? (
						<CardRow label={t("No other agent or key reaches it.")} />
					) : (
						<Rows rows={reached} busy={taking.busy} onTakeBack={takeBack} />
					)}
				</Card>
				{taking.error ? <Text style={styles.error}>{taking.error}</Text> : null}
				{moving.error ? <Text style={styles.error}>{moving.error}</Text> : null}
			</ScrollView>
		</View>
	);
};

const styles = StyleSheet.create({
	screen: { flex: 1, backgroundColor: color.background },
	content: { padding: 12, paddingBottom: 40, gap: 12 },
	gone: { color: color.mutedForeground, fontSize: size.small, padding: 16 },
	subtitle: { color: color.mutedForeground, fontSize: size.meta, marginTop: 1 },
	value: {
		flexShrink: 1,
		color: color.secondaryForeground,
		fontSize: size.small,
		textAlign: "right",
	},
	banner: {
		color: color.connectingText,
		backgroundColor: tint(color.connecting, 0.1),
		fontSize: size.small,
		padding: 8,
		borderRadius: 6,
	},
	error: { color: color.destructive, fontSize: size.small, paddingHorizontal: 4 },
});
