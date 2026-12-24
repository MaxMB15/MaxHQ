// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How the last commit, push or request goes or went, at the top of the bar
// under the Changes list. While a command runs, and once it failed, its own
// row from the conversation shows under the words, with its output once it
// ended. The phone has no way to type into a command yet, so one that asks
// something says where to answer it, and Stop ends it.

import { useI18n } from "@maxhq/shared/i18n";

import { type ComponentRef, type ReactNode, useRef } from "react";
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useStore } from "zustand";

import type { AgentId, TerminalId } from "@maxhq/shared/bindings";
import { doingText, type GitRun, runText } from "@maxhq/shared/changes/git-work";
import { attempt, failureOf } from "@maxhq/shared/composer/send";
import type { ForgeTerms } from "@maxhq/shared/forge/terms";
import { handoffOf } from "@maxhq/shared/terminal/handoff";
import { userRunOf } from "@maxhq/shared/terminal/output";
import { terminalById, waitsForYou } from "@maxhq/shared/terminal/select";
import { useTimeline } from "@maxhq/shared/timeline/use-timeline";
import { deviceName } from "@maxhq/shared/view/select";

import { useServices, useView } from "../../services";
import { color, size } from "../../theme";
import { Button } from "../../ui/Button";
import { Spinner } from "../../ui/Dot";
import { CircleCheck, CircleX, X } from "../../ui/glyphs";
import { IconButton } from "../../ui/Header";
import { notifyError } from "../../ui/notice";
import { FeedProvider } from "../agent/feed-context";
import { UserRunRow } from "../agent/RanCommands";
import { tc } from "../macs/wording";
import { PullButton } from "../pulls/PullChips";
import { gitWorkIn } from "./git";
import { useAgentDevice } from "./use-changes";

// The most of the screen it takes, so the files stay in sight.
const MOST = 0.4;

/** The command's own row, the one the conversation has. */
const RunRow = ({ runner, terminal }: { runner: AgentId; terminal: TerminalId }) => {
	const { source } = useServices();
	const timeline = useTimeline(source, runner);
	const item = useStore(timeline.store, (s) => userRunOf(s, terminal));
	const agent = useView((s) => s.view.tables.agent.get(runner));
	const device = useAgentDevice(runner);
	const name = useView((s) => (device ? deviceName(s.view, device) : ""));
	if (!item || !agent) return null;
	return (
		<FeedProvider agent={agent} device={name} store={timeline.store}>
			<UserRunRow item={item} opened />
		</FeedProvider>
	);
};

/** The command's row over `children`, scrolled to the end, since the last lines say what went wrong. */
const RunCard = ({
	runner,
	terminal,
	children,
}: {
	runner: AgentId;
	terminal: TerminalId;
	children: ReactNode;
}) => {
	const card = useRef<ComponentRef<typeof ScrollView>>(null);
	// Where you scroll to yourself stays.
	const scrolled = useRef(false);
	return (
		<ScrollView
			ref={card}
			style={styles.card}
			contentContainerStyle={styles.inCard}
			onContentSizeChange={() => {
				if (!scrolled.current) card.current?.scrollToEnd({ animated: false });
			}}
			onScrollBeginDrag={() => {
				scrolled.current = true;
			}}
		>
			<RunRow runner={runner} terminal={terminal} />
			{children}
		</ScrollView>
	);
};

/** Where to answer a command that asks something. */
const Asks = ({ terminal }: { terminal: TerminalId }) => {
	useI18n();
	const asks = useView((s) => {
		const held = terminalById(s.view, terminal);
		return held !== undefined && (waitsForYou(held) || handoffOf(true, held) !== null);
	});
	if (!asks) return null;
	return (
		<Text accessibilityLiveRegion="polite" style={styles.asks}>
			{tc(
				"The command is asking something the phone can't answer yet. Answer it in this agent's conversation on the Mac, or stop it."
			)}
		</Text>
	);
};

export const RunStatus = ({
	agent,
	run,
	terms,
	chip,
}: {
	agent: AgentId;
	run: GitRun;
	terms: ForgeTerms | null;
	/** Whether the request it opened still needs its chip here. */
	chip: boolean;
}) => {
	const { t } = useI18n();
	const services = useServices();
	const { height } = useWindowDimensions();
	const record = useView((s) => s.view.tables.agent.get(agent));
	const { terminal } = run;
	const running = run.state === "running";
	const failed = run.state === "failed";
	const stop = async (which: TerminalId) => {
		const result = await attempt(() => services.source.interruptTerminal(which));
		const reason = failureOf(result);
		if (reason !== null)
			notifyError(
				reason
					? t("Couldn't stop the command. {{reason}}.", { reason })
					: t("Couldn't stop the command.")
			);
	};
	return (
		<View accessibilityLabel={t("Git")} style={[styles.status, { maxHeight: height * MOST }]}>
			<View style={styles.line}>
				{running ? (
					<Spinner size={13} />
				) : failed ? (
					<CircleX size={15} strokeWidth={2} color={color.errorText} />
				) : (
					<CircleCheck size={15} strokeWidth={2} color={color.readyText} />
				)}
				<Text
					accessibilityLiveRegion="polite"
					style={[styles.words, failed && styles.failed]}
				>
					{runText(run, terms ?? undefined) ?? doingText(run)}
				</Text>
				{chip && run.opened && record ? (
					<PullButton agent={record} pull={run.opened.pull} />
				) : null}
				{!running ? (
					<View style={styles.dismiss}>
						<IconButton
							label={t("Dismiss")}
							onPress={() => gitWorkIn(services).dismiss(agent)}
						>
							<X size={15} strokeWidth={2.2} color={color.mutedForeground} />
						</IconButton>
					</View>
				) : terminal !== null ? (
					<Button small label={t("Stop")} onPress={() => void stop(terminal)} />
				) : null}
			</View>
			{terminal === null || run.state === "done" ? null : (
				<RunCard key={terminal} runner={run.runner} terminal={terminal}>
					{running ? <Asks terminal={terminal} /> : null}
				</RunCard>
			)}
		</View>
	);
};

const styles = StyleSheet.create({
	status: { paddingBottom: 6 },
	line: {
		minHeight: 44,
		flexDirection: "row",
		alignItems: "center",
		gap: 8,
		paddingHorizontal: 14,
	},
	// The button is wider than its cross, which lines up with the row's end.
	dismiss: { marginRight: -14 },
	words: { flex: 1, color: color.foreground, fontSize: size.small },
	failed: { color: color.errorText },
	card: { flexGrow: 0, flexShrink: 1 },
	inCard: { gap: 6, paddingHorizontal: 14 },
	asks: { color: color.busyText, fontSize: size.meta, lineHeight: 17 },
});
