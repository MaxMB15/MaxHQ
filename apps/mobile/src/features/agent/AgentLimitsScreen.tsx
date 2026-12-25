// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// An agent's memory and CPU, from its More sheet, as the desktop's agent
// menu shows them: what it uses and how that splits between its CLI and the
// tools it started, its busiest processes with Stop, then its own limits:
// Full speed, Memory limit, Compact at and Keep loaded, and Restart CLI
// now. Stop asks first and says what goes with it, and waits for the Mac's
// Let this phone do everything switch. Restart CLI now restarts the CLI in place between
// turns, so it asks nothing. A refusal shows under the row it came from.
// The numbers come with the view, so the page stays live.

import { formatNumber, useI18n } from "@maxhq/shared/i18n";

import { type ReactNode, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";

import {
	fullSpeedDetail,
	keepLoadedDetail,
	keepsAgentLimits,
	memoryLimitFrom,
	memoryLimitOptions,
	memoryLimitValue,
} from "@maxhq/shared/agent-limits/settings";
import { restartCli, restartCliFor, stopProcessFor } from "@maxhq/shared/agent-limits/actions";
import { formatGb, memorySplit, waitingText } from "@maxhq/shared/agent-limits/usage";
import { agentDevice } from "@maxhq/shared/agent-view/move-agent";
import type { Agent, InboxChange } from "@maxhq/shared/bindings";
import {
	agentCompactsAt,
	agentDeviceCompactAt,
	COMPACT_AT_CUSTOM,
	compactAtFrom,
	compactAtOptions,
	compactAtValue,
	compactSoonerDetail,
	takesCompactAt,
} from "@maxhq/shared/settings/compact-at";
import { inboxOf } from "@maxhq/shared/view/inbox";

import type { ScreenProps } from "../../navigation";
import { useServices, useView } from "../../services";
import { color, font, radius, size } from "../../theme";
import { Button } from "../../ui/Button";
import { CardRow } from "../../ui/Card";
import { ConnectionBanner } from "../../ui/ConnectionBanner";
import { Header } from "../../ui/Header";
import { Pill } from "../../ui/Pill";
import { CardBody, type Note, NoteLine } from "../devices/section";
import { useLetsPhone } from "../phone/everything";
import { CompactAtRow } from "../settings/compact-at-row";
import { PickRow, SwitchRow } from "../settings/device-parts";
import {
	type BusyRow,
	busyRows,
	type LimitPicks,
	pendingPicks,
	pickOf,
	setLimit,
	shownLimits,
} from "./limits";
import { askToStop } from "./stop";

/** CPU as a percent of one core, such as "380%", or a dash before the first reading. */
const percent = (cpu: number | null): string =>
	cpu === null ? "–" : formatNumber(Math.max(0, Math.round(cpu)) / 100, { style: "percent" });

const Section = ({ title, children }: { title?: string; children: ReactNode }) => (
	<View>
		{title ? (
			<Text accessibilityRole="header" style={styles.sectionTitle}>
				{title}
			</Text>
		) : null}
		<View style={styles.card}>{children}</View>
	</View>
);

/** One of the busiest processes, with Stop unless it's the agent's CLI or the phone can't. */
const ProcessLine = ({
	agent,
	row,
	first,
	lets,
	stopping,
	failure,
	onStop,
}: {
	agent: Agent;
	row: BusyRow;
	first: boolean;
	/** Whether the device takes this phone's Stop. */
	lets: boolean;
	stopping: boolean;
	failure: string | null;
	onStop: () => void;
}) => {
	const { t } = useI18n();
	const { name } = row.process;
	return (
		<View style={[styles.row, !first && styles.line]}>
			<View style={styles.rowTop}>
				<Text numberOfLines={1} style={[styles.processName, styles.grow]}>
					{name}
				</Text>
				{row.stops && lets ? (
					<Button
						label={stopping ? t("Stopping") : t("Stop")}
						hint={t("Stop {{name}}", { name })}
						small
						disabled={stopping}
						onPress={() => askToStop(agent, row.process, onStop)}
					/>
				) : null}
			</View>
			<Text style={styles.meta}>
				{row.meta}
				{row.after ? (
					<Text
						accessibilityHint={t("It's still running after the agent's turn ended.")}
						style={styles.mark}
					>
						{`  ${t("after the turn")}`}
					</Text>
				) : null}
			</Text>
			{failure !== null ? (
				<Text accessibilityLiveRegion="polite" style={styles.failure}>
					{failure}
				</Text>
			) : null}
		</View>
	);
};

/** The busiest processes, each stopping on its own. */
const Busiest = ({ agent, lets }: { agent: Agent; lets: boolean }) => {
	const { t } = useI18n();
	const { source } = useServices();
	const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
	const [failures, setFailures] = useState<ReadonlyMap<string, string>>(new Map());
	const rows = busyRows(agent.usage);
	if (rows.length === 0) return null;

	const stop = async (row: BusyRow) => {
		setStopping((was) => new Set(was).add(row.key));
		setFailures((was) => {
			const next = new Map(was);
			next.delete(row.key);
			return next;
		});
		const failure = await stopProcessFor(source, agent.id, row.process);
		if (failure === null) return;
		setStopping((was) => {
			const next = new Set(was);
			next.delete(row.key);
			return next;
		});
		setFailures((was) => new Map(was).set(row.key, failure));
	};

	return (
		<Section title={t("Busiest processes")}>
			{rows.map((row, i) => (
				<ProcessLine
					key={row.key}
					agent={agent}
					row={row}
					first={i === 0}
					lets={lets}
					stopping={stopping.has(row.key)}
					failure={failures.get(row.key) ?? null}
					onStop={() => void stop(row)}
				/>
			))}
		</Section>
	);
};

/**
 * Full speed, Memory limit, Compact at and Keep loaded, held as picked
 * until the device shows them back. Memory and CPU need a device that takes
 * the limits, and Compact at a Claude Code or Codex agent on one that has it.
 * Custom… under Compact at opens a field for a point under the picker.
 */
const OwnLimitsCard = ({ agent }: { agent: Agent }) => {
	const { t } = useI18n();
	const { source } = useServices();
	const view = useView((s) => s.view);
	const inbox = inboxOf(agent);
	const [picks, setPicks] = useState<LimitPicks>({});
	const [failure, setFailure] = useState<string | null>(null);
	// Whether Custom… is open under Compact at.
	const [typing, setTyping] = useState(false);
	// Each new inbox drops the picks it shows back, so a later change made
	// elsewhere isn't hidden behind an old pick.
	const [seen, setSeen] = useState(inbox);
	if (seen !== inbox) {
		setSeen(inbox);
		setPicks(pendingPicks(inbox, picks));
	}

	const shown = shownLimits(inbox, picks);
	const options = memoryLimitOptions(shown.memory_limit);
	const value = memoryLimitValue(shown.memory_limit);
	const device = agentDevice(view, agent);
	const limits = device !== null && keepsAgentLimits(view, device);
	const compacts = takesCompactAt(view, agent);
	const point = compactAtValue(shown.compact_at);
	const points = compactAtOptions(shown.compact_at, agentDeviceCompactAt(view, agent));
	const change = async (next: InboxChange) => {
		const pick = pickOf(next);
		setPicks((was) => ({ ...was, ...pick }));
		setFailure(null);
		const why = await setLimit(source, agent, next);
		if (why === null) return;
		setPicks((was) => {
			const left = { ...was };
			for (const key of Object.keys(pick) as (keyof LimitPicks)[]) delete left[key];
			return left;
		});
		setFailure(why);
	};

	return (
		<Section>
			{limits ? (
				<>
					<SwitchRow
						label={t("Full speed")}
						sub={fullSpeedDetail()}
						value={shown.full_speed}
						off={false}
						onChange={(on) => void change({ change: "full_speed", on })}
					/>
					<PickRow
						label={t("Memory limit")}
						sub={options.find((option) => option.value === value)?.detail ?? ""}
						value={value}
						options={options}
						off={false}
						onPick={(picked) =>
							void change({ change: "memory_limit", limit: memoryLimitFrom(picked) })
						}
					/>
				</>
			) : null}
			{compacts ? (
				<PickRow
					label={t("Compact at")}
					sub={
						points.find((option) => option.value === point)?.detail ??
						compactSoonerDetail()
					}
					value={point}
					options={points}
					off={false}
					onPick={(picked) => {
						setTyping(picked === COMPACT_AT_CUSTOM);
						if (picked !== COMPACT_AT_CUSTOM)
							void change({ change: "compact_at", tokens: compactAtFrom(picked) });
					}}
				/>
			) : null}
			{compacts && typing ? (
				<CompactAtRow
					tokens={agentCompactsAt(view, agent)}
					onCancel={() => setTyping(false)}
					onSave={(tokens) => {
						setTyping(false);
						void change({ change: "compact_at", tokens });
					}}
				/>
			) : null}
			{limits ? (
				<SwitchRow
					label={t("Keep loaded")}
					sub={keepLoadedDetail()}
					value={shown.keep_loaded}
					off={false}
					onChange={(on) => void change({ change: "keep_loaded", on })}
				/>
			) : null}
			{failure !== null ? (
				<CardBody>
					<NoteLine note={{ text: failure, error: true }} />
				</CardBody>
			) : null}
		</Section>
	);
};

/**
 * Restart CLI now: restarts the CLI in place to free its memory, on the
 * same conversation. While a turn runs it waits for the turn's end, and
 * it's off, with why, when no CLI runs.
 */
const Restart = ({ agent }: { agent: Agent }) => {
	useI18n();
	const { source } = useServices();
	const [busy, setBusy] = useState(false);
	const [note, setNote] = useState<Note | null>(null);
	const view = useView((s) => s.view);
	const { label, detail, off, ask } = restartCli(view, agent);
	const restart = async () => {
		setBusy(true);
		setNote(null);
		const failure = await restartCliFor(source, agent.id, ask);
		setBusy(false);
		if (failure !== null) setNote({ text: failure, error: true });
	};
	return (
		<Section>
			<CardBody first>
				<Button
					label={label}
					hint={detail}
					disabled={busy || off !== null}
					onPress={() => void restart()}
				/>
				<Text style={styles.muted}>{off ?? detail}</Text>
				<NoteLine note={note} />
			</CardBody>
		</Section>
	);
};

export const AgentLimitsScreen = ({ navigation, route }: ScreenProps<"AgentLimits">) => {
	const { t } = useI18n();
	const view = useView((s) => s.view);
	const agent = view.tables.agent.get(route.params.agent);
	const lets = useLetsPhone(agent ? agentDevice(view, agent) : null);
	const back = { label: t("Back"), onPress: () => navigation.goBack() };

	if (!agent) {
		return (
			<View style={styles.screen}>
				<Header title={t("Memory and CPU")} back={back} />
				<View style={styles.content}>
					<Text style={styles.muted}>{t("This agent is gone.")}</Text>
				</View>
			</View>
		);
	}

	const { usage } = agent;
	return (
		<View style={styles.screen}>
			<Header
				title={t("Memory and CPU")}
				back={back}
				subtitle={
					<Text numberOfLines={1} style={styles.subtitle}>
						{agent.title}
					</Text>
				}
			/>
			<ConnectionBanner />
			<ScrollView contentContainerStyle={styles.content}>
				<Section>
					{usage ? (
						<>
							<CardRow label={t("Memory")} note={memorySplit(usage)} first>
								{usage.growing ? <Pill label={t("Growing")} tone="warn" /> : null}
								<Text style={styles.value}>{formatGb(usage.memory)}</Text>
							</CardRow>
							<CardRow label={t("CPU")}>
								<Text style={styles.value}>{percent(usage.cpu)}</Text>
							</CardRow>
							{usage.waiting ? (
								<CardBody>
									<Text style={styles.waiting}>{waitingText(usage.waiting)}</Text>
								</CardBody>
							) : null}
						</>
					) : (
						<CardBody first>
							<Text style={styles.muted}>{t("Its CLI isn't running now.")}</Text>
						</CardBody>
					)}
				</Section>
				<Busiest agent={agent} lets={lets} />
				<OwnLimitsCard agent={agent} />
				<Restart agent={agent} />
			</ScrollView>
		</View>
	);
};

const styles = StyleSheet.create({
	screen: { flex: 1, backgroundColor: color.background },
	content: { padding: 14, gap: 14, paddingBottom: 40 },
	subtitle: { color: color.mutedForeground, fontSize: size.meta, marginTop: 1 },
	muted: { color: color.mutedForeground, fontSize: size.small },
	sectionTitle: {
		height: 30,
		lineHeight: 30,
		color: color.mutedForeground,
		fontSize: size.tiny,
		fontWeight: "600",
		paddingHorizontal: 4,
	},
	card: {
		borderRadius: radius.lg,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.track,
		backgroundColor: color.card,
		overflow: "hidden",
	},
	value: {
		color: color.foreground,
		fontFamily: font.mono,
		fontSize: size.small,
		fontVariant: ["tabular-nums"],
	},
	waiting: { color: color.busyText, fontSize: size.meta },
	row: {
		minHeight: 40,
		justifyContent: "center",
		paddingVertical: 6,
		paddingRight: 12,
		paddingLeft: 14,
		gap: 3,
	},
	rowTop: { flexDirection: "row", alignItems: "center", gap: 8 },
	line: { borderTopColor: color.border, borderTopWidth: StyleSheet.hairlineWidth },
	grow: { flex: 1, minWidth: 0 },
	processName: { color: color.foreground, fontFamily: font.mono, fontSize: size.meta },
	meta: { color: color.mutedForeground, fontSize: size.pill, fontVariant: ["tabular-nums"] },
	mark: { fontStyle: "italic" },
	failure: { color: color.errorText, fontSize: size.meta },
});
