// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The sheet "Edit from here" opens, with what the desktop's dialog says. It
// asks maxd what taking the agent back there would do: what goes, what the
// agent did that stays, each kind a row that opens its list, and what still
// runs. A refusal shows in its place. Its button takes the agent back and
// puts the message in the box under the conversation, sending nothing, and
// the keyboard comes up once the sheet is gone. The message leaves the
// conversation meanwhile, so the sheet belongs to the screen, not to it.

import { useI18n } from "@maxhq/shared/i18n";

import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { REWIND_WORDS, useRewindRead } from "@maxhq/shared/agent-view/rewind";
import {
	REWIND_DIALOG_WORDS,
	rewindGoes,
	rewindNotes,
	rewindRuns,
	rewindStays,
	type StaysPart,
} from "@maxhq/shared/agent-view/rewind-words";
import type { AgentId, RewindPlan, TurnId } from "@maxhq/shared/bindings";
import { quoteInbox } from "@maxhq/shared/pills/quote-inbox";
import { agentKindName } from "@maxhq/shared/status/agent-kind";

import { OS } from "../../platform";
import { useServices, useView } from "../../services";
import { color, font, radius, size, TOUCH } from "../../theme";
import { Button } from "../../ui/Button";
import { Spinner } from "../../ui/Dot";
import { ChevronDown, ChevronUp } from "../../ui/glyphs";
import { Header } from "../../ui/Header";
import { useAgentDevice } from "../changes/use-changes";
import { NeedsSwitch, useLetsPhone } from "../phone/everything";
import { takeBack } from "./rewind";

// Android closes the sheet's window at once, and the one under it takes the
// keyboard only a moment later.
const ANDROID_FOCUS_MS = 150;

/** One kind of thing that stays: its count, which opens the list of it. */
const StaysRow = ({ part, first }: { part: StaysPart; first: boolean }) => {
	const [open, setOpen] = useState(false);
	const Icon = open ? ChevronUp : ChevronDown;
	return (
		<View style={first ? null : styles.next}>
			<Pressable
				accessibilityRole="button"
				accessibilityState={{ expanded: open }}
				onPress={() => setOpen(!open)}
				style={({ pressed }) => [styles.row, pressed && styles.pressed]}
			>
				<Text style={styles.label}>{part.label}</Text>
				<Icon size={15} strokeWidth={2.2} color={color.mutedForeground} />
			</Pressable>
			{open ? (
				<View style={styles.list}>
					{part.items.map((item, index) => (
						// One step can be in a list twice, as a file edit with two files is.
						<Text key={`${item.item} ${index}`} selectable style={styles.item}>
							{item.text}
						</Text>
					))}
					{part.more ? <Text style={styles.small}>{part.more}</Text> : null}
				</View>
			) : null}
		</View>
	);
};

/** What the agent did that stays, and what still runs. */
const Stays = ({ parts, runs }: { parts: readonly StaysPart[]; runs: string | null }) => (
	<View style={styles.stays}>
		<Text accessibilityRole="header" style={styles.staysTitle}>
			{REWIND_DIALOG_WORDS.stays}
		</Text>
		{parts.length > 0 ? (
			<View style={styles.group}>
				{parts.map((part, index) => (
					<StaysRow key={part.kind} part={part} first={index === 0} />
				))}
			</View>
		) : null}
		{runs ? <Text style={styles.text}>{runs}</Text> : null}
		<Text style={styles.small}>{REWIND_DIALOG_WORDS.elsewhere}</Text>
	</View>
);

const Plan = ({
	agent,
	turn,
	plan,
	working,
	onWorking,
	onDone,
}: {
	agent: AgentId;
	turn: TurnId;
	plan: RewindPlan;
	working: boolean;
	onWorking: (working: boolean) => void;
	onDone: () => void;
}) => {
	const { t } = useI18n();
	const insets = useSafeAreaInsets();
	const { source, view } = useServices();
	const lets = useLetsPhone(useAgentDevice(agent));
	const [error, setError] = useState<string | null>(null);
	const name = useView((s) => {
		const { agent: agents, account, model_server } = s.view.tables;
		const mine = agents.get(agent);
		return mine ? agentKindName(mine, account, model_server) : t("This agent");
	});
	const parts = rewindStays(plan.stays);
	const runs = rewindRuns(plan.stays);

	const go = async () => {
		onWorking(true);
		setError(null);
		const refused = await takeBack(source, view.getState().view, agent, turn, plan);
		onWorking(false);
		if (refused === null) onDone();
		else setError(refused);
	};

	return (
		<>
			<ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
				<Text style={styles.text}>{rewindGoes(plan)}</Text>
				{/* The files to put back go here, once a plan names them. */}
				<Text style={styles.text}>{t("The files stay as they are.")}</Text>
				{parts.length > 0 || runs ? <Stays parts={parts} runs={runs} /> : null}
				{rewindNotes(plan, name).map((note) => (
					<Text key={note} style={styles.text}>
						{note}
					</Text>
				))}
			</ScrollView>
			<View style={[styles.foot, { paddingBottom: insets.bottom + 14 }]}>
				{error ? (
					<Text accessibilityRole="alert" selectable style={styles.error}>
						{error}
					</Text>
				) : null}
				<Button
					label={working ? REWIND_DIALOG_WORDS.working : REWIND_WORDS.label}
					tone="primary"
					icon={
						working ? <Spinner size={12} tone={color.primaryForeground} /> : undefined
					}
					disabled={working || !lets}
					onPress={() => void go()}
				/>
				{lets ? null : <NeedsSwitch />}
			</View>
		</>
	);
};

const Body = ({
	agent,
	turn,
	working,
	onWorking,
	onClose,
}: {
	agent: AgentId;
	turn: TurnId;
	working: boolean;
	onWorking: (working: boolean) => void;
	/** Closes the sheet, and says whether the agent went back. */
	onClose: (went: boolean) => void;
}) => {
	const { t } = useI18n();
	const { source, view } = useServices();
	const read = useRewindRead(source, view, agent, turn);
	const refused = read?.refused;
	return (
		<View style={styles.screen}>
			<Header
				title={
					refused === undefined ? REWIND_DIALOG_WORDS.title : REWIND_DIALOG_WORDS.refused
				}
				sheet
				back={{
					label: t("Close"),
					onPress: () => onClose(false),
					close: true,
					disabled: working,
				}}
			/>
			{read?.plan ? (
				<Plan
					agent={agent}
					turn={turn}
					plan={read.plan}
					working={working}
					onWorking={onWorking}
					onDone={() => onClose(true)}
				/>
			) : refused !== undefined ? (
				<Text accessibilityRole="alert" selectable style={[styles.text, styles.content]}>
					{refused}
				</Text>
			) : (
				<View accessible accessibilityRole="progressbar" style={styles.reading}>
					<Spinner size={12} />
					<Text style={styles.text}>{REWIND_DIALOG_WORDS.reading}</Text>
				</View>
			)}
		</View>
	);
};

/**
 * The sheet for an agent's screen to draw, and the call that opens it for
 * the message that started a turn, which stays the same between renders.
 */
export const useRewindSheet = (
	agent: AgentId
): { readonly ask: (turn: TurnId) => void; readonly sheet: ReactNode } => {
	// What it was last opened for, which it shows until it has slid away.
	const [asked, setAsked] = useState<{ turn: TurnId; time: number } | null>(null);
	const [open, setOpen] = useState(false);
	const [working, setWorking] = useState(false);
	const went = useRef(false);

	const ask = useCallback((turn: TurnId) => {
		setAsked((last) => ({ turn, time: (last?.time ?? 0) + 1 }));
		setOpen(true);
	}, []);
	const close = (back: boolean) => {
		went.current = back;
		setOpen(false);
	};
	/** Brings the keyboard up for the message, now that the sheet is gone. */
	const gone = useCallback(() => {
		if (went.current) quoteInbox.focus(agent);
		went.current = false;
	}, [agent]);
	// Only iOS says when a sheet is gone.
	useEffect(() => {
		if (open || OS !== "android") return;
		const timer = setTimeout(gone, ANDROID_FOCUS_MS);
		return () => clearTimeout(timer);
	}, [open, gone]);

	return {
		ask,
		sheet: (
			<Modal
				visible={open}
				animationType="slide"
				presentationStyle="pageSheet"
				onDismiss={gone}
				onRequestClose={() => {
					// Once it's on its way, only its answer closes the sheet.
					if (!working) close(false);
				}}
			>
				{asked ? (
					<Body
						key={asked.time}
						agent={agent}
						turn={asked.turn}
						working={working}
						onWorking={setWorking}
						onClose={close}
					/>
				) : null}
			</Modal>
		),
	};
};

const styles = StyleSheet.create({
	screen: { flex: 1, backgroundColor: color.background },
	// As tall as what it says, so the button follows a short plan and stays
	// in reach under a long one.
	scroll: { flexGrow: 0, flexShrink: 1 },
	content: { gap: 14, padding: 16 },
	text: { color: color.secondaryForeground, fontSize: size.body, lineHeight: 20 },
	small: { color: color.mutedForeground, fontSize: size.meta, lineHeight: 17 },
	reading: { flexDirection: "row", alignItems: "center", gap: 8, padding: 16 },
	stays: { gap: 10 },
	staysTitle: { color: color.foregroundStrong, fontSize: size.body, fontWeight: "600" },
	group: {
		overflow: "hidden",
		borderRadius: radius.lg,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.border,
		backgroundColor: color.card,
	},
	next: {
		borderTopColor: color.rowDivider,
		borderTopWidth: StyleSheet.hairlineWidth,
	},
	row: {
		minHeight: TOUCH,
		flexDirection: "row",
		alignItems: "center",
		gap: 10,
		paddingHorizontal: 14,
		paddingVertical: 10,
	},
	pressed: { backgroundColor: color.accent },
	label: {
		flex: 1,
		color: color.foreground,
		fontSize: size.body,
		fontVariant: ["tabular-nums"],
	},
	list: { gap: 6, paddingHorizontal: 14, paddingBottom: 12 },
	item: {
		color: color.secondaryForeground,
		fontFamily: font.mono,
		fontSize: size.tiny,
		lineHeight: 17,
	},
	foot: {
		gap: 8,
		paddingHorizontal: 16,
		paddingTop: 12,
	},
	error: { color: color.errorText, fontSize: size.small },
});
