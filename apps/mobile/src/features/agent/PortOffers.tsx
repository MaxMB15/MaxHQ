// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The port prompts at the top of an agent's feed, stacked as the desktop
// stacks them. The port the agent's processes started listening on last
// shows as one card that offers a forward to this phone. The rest fold
// into a strip under it, which names the first few, forwards or dismisses
// them all, and opens them as a list. A device that doesn't forward ports
// gets no offer, and neither does one that can't be reached. Forwarded
// ports leave the stack for a row of chips under the header, each opening
// its page. Stop forwarding is in Ports and processes. When a port this
// phone forwarded closes, one quiet line says the forward stopped. Forward
// needs Let this phone do everything on the Mac, and one line says so while
// it's off. With Port prompts off in Settings, none of it shows. The
// stack only follows the whole view while the agent has a port open or a
// notice to show.

import { formatNumber, useI18n } from "@maxhq/shared/i18n";

import Plug from "lucide-react-native/icons/plug";
import X from "lucide-react-native/icons/x";
import { type ReactNode, useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useStore } from "zustand";

import type { Agent, ListeningPort } from "@maxhq/shared/bindings";
import { useNow } from "@maxhq/shared/lib/clock";
import { type PortActions, usePortActions } from "@maxhq/shared/ports/actions";
import {
	agentPorts,
	type ClosedForward,
	forwardsPorts,
	isRemoteDevice,
	isUnreachable,
	subjectName,
} from "@maxhq/shared/ports/select";
import { type PortStack, portStack } from "@maxhq/shared/ports/stack";
import {
	dismissAgentClosed,
	dismissPort,
	dismissPorts,
	usePorts,
	watchClosed,
} from "@maxhq/shared/ports/store";
import { deviceName } from "@maxhq/shared/view/select";

import { useServices, useView } from "../../services";
import { color, font, radius, size, tint } from "../../theme";
import { Button } from "../../ui/Button";
import { Spinner } from "../../ui/Dot";
import { ChevronDown, ChevronUp } from "../../ui/glyphs";
import { NeedsSwitch, useLetsPhone } from "../phone/everything";
import { portPromptsPref } from "./port-prompts-pref";
import { PortPage } from "./PortPage";
import {
	dropForward,
	myNotices,
	noticeForwards,
	openPortCount,
	PHONE_HOOKS,
	portSections,
	useMyForwards,
	waitingOffers,
	watchMyForwards,
} from "./running";

const plain = (n: number) => formatNumber(n, { useGrouping: false });

/** Where the stack's ports are, such as "MaxHQ" on "devbox". */
type Place = { readonly subject: string; readonly device: string };

/** A small square button with an icon, its hit area grown to a finger's. */
const IconAction = ({
	label,
	onPress,
	children,
}: {
	label: string;
	onPress: () => void;
	children: ReactNode;
}) => (
	<Pressable
		accessibilityRole="button"
		accessibilityLabel={label}
		hitSlop={6}
		onPress={onPress}
		style={({ pressed }) => [styles.icon, pressed && styles.pressed]}
	>
		{children}
	</Pressable>
);

/** A quiet text button, for the strip's actions on every port. */
const TextAction = ({
	label,
	disabled,
	expanded,
	onPress,
	children,
}: {
	label: string;
	disabled?: boolean;
	/** Whether the list it opens is open, for the one that opens it. */
	expanded?: boolean;
	onPress: () => void;
	children?: ReactNode;
}) => (
	<Pressable
		accessibilityRole="button"
		accessibilityLabel={label}
		accessibilityState={{ disabled: Boolean(disabled), expanded }}
		disabled={disabled}
		hitSlop={8}
		onPress={onPress}
		style={({ pressed }) => [
			styles.textAction,
			pressed && styles.pressed,
			disabled && styles.off,
		]}
	>
		<Text style={styles.textActionLabel}>{label}</Text>
		{children}
	</Pressable>
);

/** Why the last action on a port failed, if it did. */
const Failure = ({ text }: { text: string | null }) =>
	text === null ? null : (
		<Text accessibilityRole="alert" style={styles.failure}>
			{text}
		</Text>
	);

/** A port's Dismiss, as an X. */
const DismissPort = ({ port }: { port: ListeningPort }) => {
	const { t } = useI18n();
	return (
		<IconAction
			label={t("Dismiss port {{port}}", { port: plain(port.port) })}
			onPress={() => dismissPort(port.id)}
		>
			<X size={14} strokeWidth={2.2} color={color.secondaryForeground} />
		</IconAction>
	);
};

/** The newest port, in full: what listens where, Forward and Dismiss. */
const NewestCard = ({
	port,
	place,
	lets,
	actions,
}: {
	port: ListeningPort;
	place: Place;
	/** Whether the device takes this phone's forwards. */
	lets: boolean;
	actions: PortActions;
}) => {
	const { t } = useI18n();

	const busy = actions.busy(port.id);
	return (
		<View style={styles.card}>
			<View style={styles.plug}>
				<Plug size={13} strokeWidth={2.2} color={color.primary} />
			</View>
			<View style={styles.text}>
				<Text numberOfLines={2} style={styles.title}>
					{t("{{subject}} on {{device}} is listening on port {{port}}.", {
						subject: place.subject,
						device: place.device,
						port: plain(port.port),
					})}
				</Text>
				<Text numberOfLines={1} style={styles.detail}>
					{t("Forward to ")}
					<Text style={styles.code}>{`localhost:${plain(port.port)}`}</Text>?
				</Text>
				<Failure text={actions.failure(port.id)} />
			</View>
			<View style={styles.buttons}>
				<Button
					label={t("Forward")}
					hint={t("Forward port {{port}}", { port: plain(port.port) })}
					tone="primary"
					small
					disabled={busy || !lets}
					icon={busy ? <Spinner size={10} tone={color.primaryForeground} /> : undefined}
					onPress={() => actions.forward(port)}
				/>
				<DismissPort port={port} />
			</View>
		</View>
	);
};

/**
 * The lines under the card for the ports behind it: how many, the first
 * few by number, and what to do with all of them.
 */
const Strip = ({
	stack,
	lets,
	listed,
	onList,
	actions,
}: {
	stack: PortStack;
	lets: boolean;
	/** Whether the list of the rest is open. */
	listed: boolean;
	onList: (listed: boolean) => void;
	actions: PortActions;
}) => {
	const { t } = useI18n();

	const count = stack.rest.length;
	const every = [stack.newest, ...stack.rest];
	return (
		<View style={styles.strip}>
			<View style={styles.stripLine}>
				<Text style={styles.stripCount}>
					{t("{{countText}} more ports", { count, countText: formatNumber(count) })}
				</Text>
				{listed ? null : (
					<>
						{stack.chips.map((port) => (
							<Pressable
								key={port.id}
								accessibilityRole="button"
								accessibilityLabel={t("Show port {{port}}", {
									port: plain(port.port),
								})}
								hitSlop={CHIP_SLOP}
								onPress={() => onList(true)}
								style={({ pressed }) => [styles.chip, pressed && styles.pressed]}
							>
								<Text style={styles.chipText}>{plain(port.port)}</Text>
							</Pressable>
						))}
						{stack.more > 0 ? (
							<Text style={styles.more}>+{formatNumber(stack.more)}</Text>
						) : null}
					</>
				)}
			</View>
			<View style={styles.stripLine}>
				<TextAction
					label={t("Forward all")}
					disabled={!lets}
					onPress={() =>
						every
							.filter((port) => !actions.busy(port.id))
							.forEach((port) => actions.forward(port))
					}
				/>
				<TextAction
					label={t("Dismiss all")}
					onPress={() => dismissPorts(every.map((port) => port.id))}
				/>
				<View style={styles.grow} />
				<TextAction
					label={listed ? t("Hide") : t("Show all")}
					expanded={listed}
					onPress={() => onList(!listed)}
				>
					{listed ? (
						<ChevronUp size={12} strokeWidth={2.2} color={color.secondaryForeground} />
					) : (
						<ChevronDown
							size={12}
							strokeWidth={2.2}
							color={color.secondaryForeground}
						/>
					)}
				</TextAction>
			</View>
		</View>
	);
};

/** A port behind the card, in the open list: its number, its process, Forward and Dismiss. */
const RestRow = ({
	port,
	lets,
	actions,
}: {
	port: ListeningPort;
	lets: boolean;
	actions: PortActions;
}) => {
	const { t } = useI18n();

	const busy = actions.busy(port.id);
	return (
		<View style={styles.row}>
			<View style={styles.rowLine}>
				<Text style={styles.rowNumber}>{plain(port.port)}</Text>
				<Text numberOfLines={1} style={styles.rowProcess}>
					{port.process?.name ?? t("Unknown process")}
					{port.process ? (
						<Text style={styles.rowCommand}>{`  ${port.process.command}`}</Text>
					) : null}
				</Text>
				<Button
					label={t("Forward")}
					hint={t("Forward port {{port}}", { port: plain(port.port) })}
					small
					disabled={busy || !lets}
					icon={busy ? <Spinner size={10} tone={color.foreground} /> : undefined}
					onPress={() => actions.forward(port)}
				/>
				<DismissPort port={port} />
			</View>
			<Failure text={actions.failure(port.id)} />
		</View>
	);
};

/** The one quiet line that says a forward stopped, inside the stack or on its own. */
const ClosedLine = ({
	notice,
	notices,
	device,
	joined,
}: {
	notice: ClosedForward;
	/** Every notice about the agent's forwards, which Dismiss clears with it. */
	notices: readonly ClosedForward[];
	device: string;
	/** Whether it sits under the card rather than on its own. */
	joined: boolean;
}) => {
	const { t } = useI18n();

	const dismiss = () => {
		const { mine } = useMyForwards.getState();
		for (const each of notices)
			for (const port of noticeForwards(each, mine)) dropForward(port);
		dismissAgentClosed(notice.agent);
	};
	return (
		<View style={[styles.closed, joined ? styles.closedJoined : styles.closedAlone]}>
			<Plug size={12} strokeWidth={2.2} color={color.mutedForeground} />
			<Text numberOfLines={2} style={styles.closedText}>
				{t(
					"Port {{port}} closed on {{device}}. Forwarding to localhost:{{localPort}} stopped.",
					{
						port: plain(notice.port),
						device,
						localPort: plain(notice.localPort),
					}
				)}
			</Text>
			<IconAction
				label={t("Dismiss the notice about port {{port}}", { port: plain(notice.port) })}
				onPress={dismiss}
			>
				<X size={13} strokeWidth={2.4} color={color.mutedForeground} />
			</IconAction>
		</View>
	);
};

/** The stack itself, following the whole view. */
const Stack = ({ agent }: { agent: Agent }) => {
	const { source } = useServices();
	const view = useView((s) => s.view);
	const dismissed = usePorts((s) => s.dismissed);
	const closed = usePorts((s) => s.closed);
	const mine = useMyForwards((s) => s.mine);
	const actions = usePortActions(source, PHONE_HOOKS);
	const now = useNow(60_000);
	const [listed, setListed] = useState(false);

	const workspace = view.tables.workspace.get(agent.workspace);
	const device = workspace?.device ?? null;
	const lets = useLetsPhone(device);
	if (!workspace || device === null) return null;

	const offline = isRemoteDevice(view, device) && isUnreachable(view, device, now);
	// Every device is another computer to the phone, so each port gets a forward to offer.
	const stack =
		forwardsPorts(view, device) && !offline
			? portStack(waitingOffers(view, agent.id, mine, dismissed))
			: null;
	const notices = myNotices(closed, mine, agent.id, agentPorts(view, agent.id));
	const notice = notices.at(-1) ?? null;
	if (!stack && !notice) return null;

	const place = { subject: subjectName(view, workspace), device: deviceName(view, device) };
	const noticeLine = notice ? (
		<ClosedLine
			notice={notice}
			notices={notices}
			device={deviceName(view, notice.device)}
			joined={stack !== null}
		/>
	) : null;
	const behind = stack !== null && stack.rest.length > 0;
	const open = behind && listed;

	return (
		<View style={styles.section}>
			{stack ? (
				<View style={behind && !open ? styles.piled : null}>
					{behind && !open ? (
						<>
							<View style={[styles.layer, styles.layerBack]} />
							<View style={[styles.layer, styles.layerMiddle]} />
						</>
					) : null}
					<View style={styles.box}>
						<NewestCard
							key={stack.newest.id}
							port={stack.newest}
							place={place}
							lets={lets}
							actions={actions}
						/>
						{behind ? (
							<Strip
								stack={stack}
								lets={lets}
								listed={open}
								onList={setListed}
								actions={actions}
							/>
						) : null}
						{open ? (
							<ScrollView style={styles.list} nestedScrollEnabled>
								{stack.rest.map((port) => (
									<RestRow
										key={port.id}
										port={port}
										lets={lets}
										actions={actions}
									/>
								))}
							</ScrollView>
						) : null}
						{noticeLine}
					</View>
				</View>
			) : (
				noticeLine
			)}
			{stack && !lets ? <NeedsSwitch /> : null}
		</View>
	);
};

/**
 * The agent's port prompts at the top of its feed, or nothing while no port
 * waits on you, nor a notice.
 */
export const PortOffers = ({ agent }: { agent: Agent }) => {
	const { view: store } = useServices();
	useEffect(() => watchClosed(store), [store]);
	useEffect(() => watchMyForwards(store), [store]);

	// A cheap look on every change, so the stack follows the view only while it shows.
	const open = useView((s) => openPortCount(s.view, agent.id) > 0);
	const notice = usePorts((s) => s.closed.some((closed) => closed.agent === agent.id));
	const shown = useStore(portPromptsPref, (s) => s.shown);
	return shown && (open || notice) ? <Stack agent={agent} /> : null;
};

/** The chips themselves, following the whole view. */
const Chips = ({ agent }: { agent: Agent }) => {
	const { t } = useI18n();

	const view = useView((s) => s.view);
	const mine = useMyForwards((s) => s.mine);
	const now = useNow(60_000);
	const [page, setPage] = useState<number | null>(null);

	const workspace = view.tables.workspace.get(agent.workspace);
	if (!workspace) return null;
	const { forwarded } = portSections(view, workspace, mine);
	// An open page stays while its forward goes, so it can say it failed.
	if (forwarded.length === 0 && page === null) return null;

	const device = deviceName(view, workspace.device);
	const offline =
		isRemoteDevice(view, workspace.device) && isUnreachable(view, workspace.device, now);
	const from = t("From {{from}}", {
		from: t("{{subject}} on {{device}}", { subject: subjectName(view, workspace), device }),
	});
	return (
		<View style={styles.bar}>
			{forwarded.length > 0 ? (
				<Plug size={12} strokeWidth={2.2} color={color.readyText} />
			) : null}
			{forwarded.map(({ port, forward }) => (
				<Pressable
					key={port.id}
					accessibilityRole="button"
					accessibilityLabel={t("Open localhost:{{port}}", {
						port: plain(forward.local),
					})}
					accessibilityHint={
						offline
							? t(
									"{{device}} can't be reached. The forward picks up again once it's back.",
									{ device }
								)
							: from
					}
					hitSlop={CHIP_SLOP}
					onPress={() => setPage(forward.local)}
					style={({ pressed }) => [
						styles.chip,
						styles.forwardChip,
						pressed && styles.pressed,
						offline && styles.off,
					]}
				>
					<Text numberOfLines={1} style={styles.chipText}>
						{`localhost:${plain(forward.local)}`}
					</Text>
				</Pressable>
			))}
			<PortPage local={page} onClose={() => setPage(null)} />
		</View>
	);
};

/**
 * The ports this phone forwards in the agent's workspace, as a row of chips
 * under the header that open each page, or nothing while it forwards none.
 */
export const ForwardChips = ({ agent }: { agent: Agent }) => {
	const { view: store } = useServices();
	useEffect(() => watchMyForwards(store), [store]);

	const any = useMyForwards((s) => s.mine.size > 0);
	return any ? <Chips agent={agent} /> : null;
};

const CHIP_SLOP = { top: 11, bottom: 11, left: 2, right: 2 };

const styles = StyleSheet.create({
	section: {
		paddingHorizontal: 12,
		paddingVertical: 8,
		borderBottomColor: color.rowDivider,
		borderBottomWidth: StyleSheet.hairlineWidth,
	},
	// Room under the card for the edges of the two ports behind it.
	piled: { paddingBottom: 10 },
	layer: { position: "absolute", borderRadius: radius.lg, borderWidth: 1 },
	layerBack: {
		left: 20,
		right: 20,
		top: 12,
		bottom: 0,
		borderColor: color.border,
		backgroundColor: color.background,
	},
	layerMiddle: {
		left: 10,
		right: 10,
		top: 6,
		bottom: 5,
		borderColor: color.track,
		backgroundColor: color.subpanel,
	},
	box: {
		overflow: "hidden",
		borderRadius: radius.lg,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.input,
		backgroundColor: color.card,
	},
	card: {
		flexDirection: "row",
		alignItems: "center",
		gap: 10,
		minHeight: 48,
		paddingVertical: 7,
		paddingLeft: 10,
		paddingRight: 6,
	},
	plug: {
		width: 26,
		height: 26,
		borderRadius: radius.sm,
		alignItems: "center",
		justifyContent: "center",
		backgroundColor: tint(color.primary, 0.14),
	},
	text: { flex: 1, minWidth: 0, gap: 2 },
	title: { color: color.foreground, fontSize: size.meta, lineHeight: 16 },
	detail: { color: color.mutedForeground, fontSize: size.pill },
	code: { color: color.secondaryForeground, fontFamily: font.mono, fontSize: size.pill },
	failure: { color: color.errorText, fontSize: size.pill },
	buttons: { flexDirection: "row", alignItems: "center", gap: 2 },
	icon: {
		width: 32,
		height: 32,
		borderRadius: radius.sm,
		alignItems: "center",
		justifyContent: "center",
	},
	pressed: { backgroundColor: color.accent },
	off: { opacity: 0.4 },
	strip: {
		gap: 2,
		paddingTop: 6,
		paddingBottom: 2,
		paddingLeft: 10,
		paddingRight: 4,
		borderTopColor: color.border,
		borderTopWidth: StyleSheet.hairlineWidth,
		backgroundColor: color.subpanel,
	},
	stripLine: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
	stripCount: { color: color.secondaryForeground, fontSize: size.tiny },
	more: { color: color.mutedForeground, fontSize: size.tiny },
	grow: { flexGrow: 1 },
	textAction: {
		flexDirection: "row",
		alignItems: "center",
		gap: 4,
		height: 30,
		paddingHorizontal: 6,
		borderRadius: radius.sm,
	},
	textActionLabel: { color: color.secondaryForeground, fontSize: size.tiny },
	chip: {
		height: 22,
		justifyContent: "center",
		paddingHorizontal: 6,
		borderRadius: radius.sm,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.track,
		backgroundColor: color.secondary,
	},
	chipText: {
		color: color.secondaryForeground,
		fontFamily: font.mono,
		fontSize: size.pill,
		fontVariant: ["tabular-nums"],
	},
	list: {
		maxHeight: 220,
		borderTopColor: color.border,
		borderTopWidth: StyleSheet.hairlineWidth,
		backgroundColor: color.subpanel,
	},
	row: {
		gap: 2,
		paddingVertical: 4,
		paddingLeft: 10,
		paddingRight: 6,
		borderBottomColor: color.rowDivider,
		borderBottomWidth: StyleSheet.hairlineWidth,
	},
	rowLine: { flexDirection: "row", alignItems: "center", gap: 8 },
	rowNumber: {
		width: 44,
		color: color.foreground,
		fontFamily: font.mono,
		fontSize: size.meta,
		fontVariant: ["tabular-nums"],
	},
	rowProcess: { flex: 1, minWidth: 0, color: color.foreground, fontSize: size.meta },
	rowCommand: { color: color.mutedForeground, fontFamily: font.mono, fontSize: size.pill },
	closed: {
		flexDirection: "row",
		alignItems: "center",
		gap: 8,
		minHeight: 36,
		paddingLeft: 10,
		paddingRight: 2,
	},
	closedJoined: {
		borderTopColor: color.border,
		borderTopWidth: StyleSheet.hairlineWidth,
		backgroundColor: color.subpanel,
	},
	closedAlone: {
		borderRadius: radius.lg,
		borderWidth: 1,
		borderStyle: "dashed",
		borderColor: color.input,
	},
	closedText: { flex: 1, minWidth: 0, color: color.mutedForeground, fontSize: size.pill },
	bar: {
		flexDirection: "row",
		flexWrap: "wrap",
		alignItems: "center",
		gap: 6,
		paddingHorizontal: 14,
		paddingVertical: 6,
		borderBottomColor: color.border,
		borderBottomWidth: StyleSheet.hairlineWidth,
	},
	forwardChip: { borderColor: tint(color.ready, 0.35) },
});
