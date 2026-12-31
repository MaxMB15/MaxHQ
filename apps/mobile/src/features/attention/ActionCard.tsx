// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// An action an agent asked you to do, such as plug a phone in or type an
// address, on the question card's frame in the action's own color: what to
// do and why, on which machine, the steps, MaxHQ's own check, the value it
// asks for in a field fit for its kind, and Done, Can't do this, Later and
// Dismiss. An optional one counts down to the agent's fallback and offers
// "Use the fallback now" and "Wait for me" in place of Dismiss, since its
// agent waits on that. Later opens a sheet of times, as the phone's other
// choices do. In the inbox the agent's title leads the card, the steps fold
// away and Done takes no note. Once it ends it shrinks to a line or two
// that say how, with where the answer came from when yours lost to it, and
// Done anyway for a day after an optional one went with its fallback. What
// you type stays when the card goes, until it ends, but a secret goes with
// its card.

import { useI18n } from "@maxhq/shared/i18n";

import * as Haptics from "expo-haptics";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { Animated, Pressable, StyleSheet, Text, useAnimatedValue, View } from "react-native";

import {
	ACTION_WORDS,
	BACK,
	cantAnswer,
	checkValue,
	doneAnswer,
	fallbackAnswer,
	laterChange,
	laterChoices,
	secretHint,
	toDoText,
	WAIT_FOR_ME,
} from "@maxhq/shared/actions/actions";
import {
	ACTION_CARD_WORDS,
	answeredElsewhereText,
	doneAnywayUntil,
} from "@maxhq/shared/actions/card";
import { actionSettingsOf, DEFAULT_ACTION_SETTINGS } from "@maxhq/shared/actions/settings";
import { keep, keptValue } from "@maxhq/shared/agent-view/kept";
import { lateText, SECRET_ASKED, type SendState, useSend } from "@maxhq/shared/agent-view/answer";
import type { ActionChange, AgentId, AttentionEvent, Vendor } from "@maxhq/shared/bindings";
import type { ActionResult } from "@maxhq/shared/data/source";
import { useNow } from "@maxhq/shared/lib/clock";
import { formatAgoShort, formatClock, formatSpanShort } from "@maxhq/shared/status/format";
import { VENDOR_NAME } from "@maxhq/shared/status/usage";
import { deviceName } from "@maxhq/shared/view/select";

import { useServices, useView } from "../../services";
import { color, font, radius, size, tint } from "../../theme";
import { Button } from "../../ui/Button";
import { choose } from "../../ui/choose";
import { Spinner } from "../../ui/Dot";
import { AttachedField, Input } from "../../ui/Field";
import {
	Ban,
	Bell,
	Check,
	ClipboardCheck,
	CircleX,
	GitFork,
	Hourglass,
	KeyRound,
	Laptop,
	Smartphone,
} from "../../ui/glyphs";
import { MarkdownText } from "../../ui/MarkdownText";
import { useReduceMotion } from "../../ui/motion";
import { StillCard } from "../../ui/StillCard";
import {
	type ActionCardData,
	actionOfEvent,
	checkLine,
	endedLook,
	leftOf,
	needLine,
	putOff,
	remindedLine,
	shareOf,
	valueKeys,
	waitingLine,
} from "./action";
import { typedAnswers, useTyped } from "./kept";
import { usePromptPrefs, usePromptTones } from "./prompt-prefs";
import type { PromptTone } from "./prompt-tones";
import { useAnswer } from "./use-answer";

const MINUTE = 60_000;

/** The icon for what it asks: a phone to plug in, a secret, or anything else. */
const IconOf = ({
	data,
	tint: tone,
	size: side,
}: {
	data: ActionCardData;
	tint: string;
	size: number;
}) => {
	const props = { size: side, color: tone, strokeWidth: 2 };
	if (data.ask.value?.kind === "secret") return <KeyRound {...props} />;
	if (data.ask.check?.check === "usb_device") return <Smartphone {...props} />;
	return <ClipboardCheck {...props} />;
};

/** The icon, pulsing gently while a new required action still asks to be seen. */
const Glyph = ({
	data,
	tone,
	pulsing,
}: {
	data: ActionCardData;
	tone: PromptTone;
	pulsing: boolean;
}) => {
	const fade = useAnimatedValue(1);
	const still = useReduceMotion();
	useEffect(() => {
		fade.setValue(1);
		if (!pulsing || still) return;
		const loop = Animated.loop(
			Animated.sequence([
				Animated.timing(fade, { toValue: 0.35, duration: 900, useNativeDriver: true }),
				Animated.timing(fade, { toValue: 1, duration: 900, useNativeDriver: true }),
			])
		);
		loop.start();
		return () => loop.stop();
	}, [fade, pulsing, still]);
	return (
		<Animated.View style={{ opacity: fade }}>
			<IconOf data={data} tint={tone.accent} size={16} />
		</Animated.View>
	);
};

export const ActionCard = ({
	data,
	agent,
	vendor,
	title,
	tag,
	end,
	onOpen,
	readOnly = false,
}: {
	data: ActionCardData;
	/** The agent whose feed shows it. */
	agent: AgentId;
	vendor: Vendor;
	/** The agent's title, set in the inbox, where the card sits among others. */
	title?: string;
	/** The tag naming the agent's Mac, while several Macs show together. */
	tag?: ReactNode;
	/** What ends the card's first line, such as its Dismiss in the list. */
	end?: ReactNode;
	onOpen?: () => void;
	/** Set where nothing answers it, as a finished sub-agent's feed. */
	readOnly?: boolean;
}) => {
	const tones = usePromptTones();
	const over = data.end !== null;
	useEffect(() => {
		if (over) typedAnswers.drop(data.attention);
	}, [over, data.attention]);
	return data.end ? (
		<EndedAction data={data} agent={agent} readOnly={readOnly} tone={tones.action} />
	) : (
		<OpenAction
			data={data}
			agent={agent}
			vendor={vendor}
			title={title}
			tag={tag}
			end={end}
			onOpen={onOpen}
			readOnly={readOnly}
			tone={tones.action}
		/>
	);
};

/** An action's card from its event alone, where the feed has no card for it. */
export const ActionEventCard = ({
	event,
	...rest
}: { event: AttentionEvent } & Omit<Parameters<typeof ActionCard>[0], "data">) => {
	const data = useMemo(() => actionOfEvent(event), [event]);
	return data ? <ActionCard data={data} {...rest} /> : null;
};

const OpenAction = ({
	data,
	agent,
	vendor,
	title,
	tag,
	end,
	onOpen,
	readOnly,
	tone,
}: {
	data: ActionCardData;
	agent: AgentId;
	vendor: Vendor;
	title?: string;
	tag?: ReactNode;
	end?: ReactNode;
	onOpen?: () => void;
	readOnly: boolean;
	tone: PromptTone;
}) => {
	const { t } = useI18n();
	const { source } = useServices();
	const now = useNow(30_000);
	const inbox = title !== undefined;
	const { ask, attention } = data;
	const who = VENDOR_NAME[vendor];
	const pulseMinutes = usePromptPrefs((prefs) => prefs.pulseMinutes);
	const laterMinutes = usePromptPrefs((prefs) => prefs.laterMinutes);
	const morningHour = usePromptPrefs((prefs) => prefs.morningHour);

	// The names the card shows, each read from the view on its own so the
	// card draws again only when one of them changes.
	const place = useView((s) =>
		s.view.tables.device.has(ask.device) ? deviceName(s.view, ask.device) : ask.device_name
	);
	const check = useView((s) => checkLine(data, (id) => deviceName(s.view, id)));
	const askedBy = useView((s) =>
		ask.asked_by ? (s.view.tables.agent.get(ask.asked_by)?.title ?? null) : null
	);
	// A secret's file lives on the agent's own device, by that device's settings.
	const secretHours = useView((s) => {
		const workspace = s.view.tables.workspace.get(
			s.view.tables.agent.get(agent)?.workspace ?? ""
		);
		return workspace
			? actionSettingsOf(s.view, workspace.device).secret_hours
			: DEFAULT_ACTION_SETTINGS.secret_hours;
	});

	// The phone's core always puts actions off; a source without the call says so.
	const change = useCallback(
		(next: ActionChange): Promise<ActionResult> =>
			source.actionLater?.(attention, next) ??
			Promise.resolve({
				status: "error",
				error: { kind: "failed", message: t("Not available now") },
			}),
		[source, attention, t]
	);
	// The agent goes along, so an answer finds its device even once the
	// request closed.
	const { state, submit, sending } = useAnswer(attention, agent);
	const [changed, submitChange] = useSend<ActionChange>(change);
	// Your answer lost to another device's: the card folds once its end
	// arrives, and says there where the first one came from.
	const lost = state.state === "late";
	useEffect(() => {
		if (lost) keep(lostKey(attention), true);
	}, [lost, attention]);
	const sent = state.state === "sent";
	useEffect(() => {
		if (sent || lost) typedAnswers.drop(attention);
	}, [sent, lost, attention]);
	// You feel whether an answer went, without looking.
	useEffect(() => {
		const { Success, Warning } = Haptics.NotificationFeedbackType;
		if (state.state === "sent") void Haptics.notificationAsync(Success);
		if (state.state === "failed") void Haptics.notificationAsync(Warning);
	}, [state.state]);

	const [typed, type] = useTyped(attention);
	const { note, text: reason } = typed;
	const [cant, setCant] = useState(reason !== "");
	const [steps, setSteps] = useState(!inbox);
	const busy = state.state === "sending" || state.state === "sent" || changed.state === "sending";
	const open = state.state !== "late" && state.state !== "sent" && !readOnly;
	const optional = ask.need === "optional";
	const left = leftOf(data, now);
	const share = shareOf(data, now);
	const later = putOff(data, now);
	const asked = ask.value ?? null;
	const keys = asked ? valueKeys(asked.kind) : null;
	// A secret is never kept.
	const [secret, setSecret] = useState("");
	const value = keys?.secure ? secret : typed.value;
	const checked = asked && value.trim() ? checkValue(asked.kind, value) : null;
	const pulsing = inbox && !optional && !later && now - data.since < pulseMinutes * MINUTE;
	const side = inbox
		? left !== null
			? t("{{time}} left", { time: formatSpanShort(Math.max(MINUTE, left)) })
			: `${toDoText(1)} · ${formatAgoShort(data.since, now)}`
		: waitingLine(data, now, who);
	const reminded = remindedLine(data, now);

	const pickLater = () =>
		choose(
			ACTION_WORDS.later,
			laterChoices(Date.now(), laterMinutes, morningHour).map((choice) => ({
				label: choice.label,
				value: formatClock(choice.until),
				pick: () => submitChange(laterChange(choice.until)),
			})),
			ask.title
		);

	return (
		<StillCard
			style={[
				styles.card,
				inbox ? styles.inboxCard : styles.feedCard,
				inbox
					? { borderColor: tint(tone.accent, 0.4) }
					: {
							borderColor: tint(tone.accent, 0.45),
							backgroundColor: tint(tone.accent, 0.07),
						},
			]}
			accessibilityLabel={ACTION_WORDS.card}
		>
			<Pressable
				disabled={!onOpen}
				onPress={onOpen}
				accessibilityRole={onOpen ? "link" : undefined}
				style={styles.top}
			>
				<View style={styles.head}>
					<Glyph data={data} tone={tone} pulsing={pulsing} />
					{inbox ? (
						<Text style={styles.agent} numberOfLines={1}>
							{title}
						</Text>
					) : (
						<View style={styles.grow}>
							<Text style={[styles.label, { color: tone.text }]}>
								{ACTION_WORDS.card}
							</Text>
							<Text style={styles.title}>{ask.title}</Text>
						</View>
					)}
					{tag}
					<Text style={[styles.side, { color: tone.text }]}>{side}</Text>
					{end}
				</View>
				{inbox ? <Text style={styles.title}>{ask.title}</Text> : null}
			</Pressable>
			{left !== null && share !== null ? (
				<View style={styles.fallback}>
					<Text style={styles.body}>{needLine(data, now, who)}</Text>
					<View style={styles.track}>
						<View
							style={[
								styles.bar,
								{
									width: `${Math.round(share * 100)}%`,
									backgroundColor: tone.accent,
								},
							]}
						/>
					</View>
				</View>
			) : null}
			<View style={styles.meta}>
				{optional ? null : (
					<View style={[styles.pill, { borderColor: tint(tone.accent, 0.4) }]}>
						<Text style={[styles.pillText, { color: tone.text }]}>
							{ACTION_WORDS.required}
						</Text>
					</View>
				)}
				<View style={styles.pill}>
					<Laptop size={11} color={color.secondaryForeground} strokeWidth={2} />
					<Text style={styles.pillText} numberOfLines={1}>
						{t("On {{device}}", { device: place })}
					</Text>
				</View>
				{askedBy ? (
					<Text style={styles.small} numberOfLines={1}>
						{t("Asked by {{agent}}", { agent: askedBy })}
					</Text>
				) : null}
			</View>
			{ask.steps ? (
				steps ? (
					<MarkdownText text={ask.steps} agent={agent} />
				) : (
					<Pressable
						accessibilityRole="button"
						accessibilityState={{ expanded: false }}
						onPress={() => setSteps(true)}
						hitSlop={8}
					>
						<Text style={[styles.link, { color: tone.text }]}>{t("Show steps")}</Text>
					</Pressable>
				)
			) : null}
			{ask.why ? <Text style={styles.why}>{t("Why: {{why}}", { why: ask.why })}</Text> : null}
			{check ? (
				<View style={styles.line}>
					{data.checking?.state === "watching" ? (
						<Spinner tone={tone.accent} size={11} width={1.5} />
					) : null}
					<Text style={[styles.body, { color: tone.text }]}>{check}</Text>
				</View>
			) : null}
			{reminded ? (
				<View style={styles.line}>
					<Bell size={12} color={color.mutedForeground} strokeWidth={2} />
					<Text style={styles.small}>{reminded}</Text>
				</View>
			) : null}
			{later && data.clock.later_until != null ? (
				<View style={styles.line}>
					<Text style={[styles.small, styles.grow]}>
						{t("Put off until {{time}}", { time: formatClock(data.clock.later_until) })}
					</Text>
					{open ? (
						<Button
							label={t("Bring it back")}
							small
							disabled={busy}
							onPress={() => submitChange(BACK)}
						/>
					) : null}
				</View>
			) : null}
			{open && asked && keys ? (
				<View style={styles.field}>
					<Text style={[styles.fieldLabel, { color: tone.text }]}>{asked.label}</Text>
					<Input
						value={value}
						onChangeText={(value) => (keys.secure ? setSecret(value) : type({ value }))}
						placeholder={asked.placeholder ?? undefined}
						accessibilityLabel={asked.label}
						keyboardType={keys.keyboardType}
						autoCapitalize={keys.autoCapitalize}
						autoCorrect={keys.autoCorrect}
						spellCheck={keys.autoCorrect}
						secureTextEntry={keys.secure}
						textContentType={keys.secure ? "password" : "none"}
						editable={!busy}
						returnKeyType="send"
						onSubmitEditing={() => {
							if (checked?.ok) submit(doneAnswer(null, checked.value));
						}}
						style={[styles.input, keys.mono && styles.mono]}
					/>
					{checked && !checked.ok ? (
						<Text style={styles.wrong} accessibilityLiveRegion="polite">
							{checked.reason}
						</Text>
					) : null}
					{keys.secure ? (
						<Text style={styles.small}>
							{`${t(SECRET_ASKED)} ${secretHint(secretHours)}`}
						</Text>
					) : null}
				</View>
			) : null}
			{open && !asked && !inbox ? (
				<Input
					value={note}
					onChangeText={(note) => type({ note })}
					placeholder={t("Add a note, or just press Done")}
					accessibilityLabel={t("Note")}
					editable={!busy}
					style={styles.input}
				/>
			) : null}
			{open ? (
				<View style={styles.buttons}>
					<View style={styles.row}>
						<Button
							label={asked ? t("Send") : ACTION_WORDS.done}
							tone="primary"
							grow={1}
							disabled={busy || (asked !== null && !checked?.ok)}
							onPress={() =>
								submit(
									asked
										? doneAnswer(null, checked?.ok ? checked.value : "")
										: doneAnswer(note)
								)
							}
						/>
					</View>
					{optional ? (
						<View style={styles.row}>
							<Button
								label={ACTION_WORDS.fallbackNow}
								icon={
									<GitFork size={14} color={color.foreground} strokeWidth={2} />
								}
								grow={1}
								disabled={busy}
								onPress={() => submit(fallbackAnswer())}
							/>
						</View>
					) : null}
					<View style={styles.row}>
						{optional ? (
							<Button
								label={ACTION_WORDS.waitForMe}
								grow={1}
								disabled={busy}
								onPress={() => submitChange(WAIT_FOR_ME)}
							/>
						) : (
							<Button
								label={ACTION_WORDS.cant}
								tone={cant ? "danger" : "secondary"}
								grow={1}
								disabled={busy}
								onPress={() => setCant((was) => !was)}
							/>
						)}
						<Button
							label={ACTION_WORDS.later}
							grow={1}
							disabled={busy}
							onPress={pickLater}
						/>
					</View>
					{cant && !optional ? (
						<AttachedField
							value={reason}
							onChange={(text) => type({ text })}
							placeholder={t("Why not, or what to do instead")}
							label={ACTION_WORDS.cant}
							button={t("Send")}
							danger
							disabled={busy}
							needsText
							onSubmit={() => submit(cantAnswer(reason))}
						/>
					) : null}
					{optional ? null : (
						<Button
							label={t("Dismiss")}
							tone="link"
							small
							hint={t(
								"Closes it without an answer. The agent hears with your next message."
							)}
							disabled={busy}
							onPress={() => submit({ type: "dismiss" })}
						/>
					)}
				</View>
			) : null}
			<Outcome state={state} now={now} sending={sending} />
			{state.state === "failed" ? <Text style={styles.wrong}>{state.message}</Text> : null}
			{changed.state === "failed" ? (
				<Text style={styles.wrong}>{changed.message}</Text>
			) : null}
		</StillCard>
	);
};

const Outcome = ({
	state,
	now,
	sending,
}: {
	state: SendState;
	now: number;
	/** What to say while it's on its way. */
	sending: string;
}) => {
	const { t } = useI18n();
	// An answer that lost says where and when the first came from.
	const line =
		state.state === "late"
			? lateText(state, now)
			: state.state === "sent"
				? t("Sent")
				: state.state === "sending"
					? sending
					: null;
	if (!line) return null;
	return (
		<Text accessibilityRole="text" accessibilityLiveRegion="polite" style={styles.small}>
			{line}
		</Text>
	);
};

/** The mark an ended card starts with, by how it ended. */
const EndMark = ({ state, tone }: { state: string; tone: PromptTone }) => {
	const props = { size: 15, strokeWidth: 2 };
	switch (state) {
		case "done":
			return <Check {...props} color={tone.accent} />;
		case "fell_back":
			return <GitFork {...props} color={color.mutedForeground} />;
		case "expired":
			return <Hourglass {...props} color={color.subtleForeground} />;
		case "withdrawn":
			return <CircleX {...props} color={color.subtleForeground} />;
		default:
			return <Ban {...props} color={color.subtleForeground} />;
	}
};

/** Where a card notes that your answer lost to another device's. */
const lostKey = (attention: string): string => `action-lost:${attention}`;

/**
 * An action that ended, in a line or two: how, what it was, and what came
 * with it. When your answer lost to another device's it says where that
 * one came from, and for a day after an optional one went with its
 * fallback it offers Done anyway, which goes to the agent as a note.
 */
const EndedAction = ({
	data,
	agent,
	readOnly,
	tone,
}: {
	data: ActionCardData;
	agent: AgentId;
	readOnly: boolean;
	tone: PromptTone;
}) => {
	const { t } = useI18n();
	const now = useNow(60_000);
	const look = useMemo(() => (data.end ? endedLook(data.ask, data.end) : null), [data]);
	const { attention } = data;
	// The request is closed, so the agent says where it goes.
	const { state, submit, sending } = useAnswer(attention, agent);
	if (!look || !data.end) return null;
	const lost = keptValue(lostKey(attention), false);
	const until = doneAnywayUntil(data.end);
	const anyway = !readOnly && until !== null && until > now && state.state !== "sent";
	return (
		<View style={styles.ended} accessibilityLabel={`${look.head}: ${data.ask.title}`}>
			<View style={styles.endMark}>
				<EndMark state={look.state} tone={tone} />
			</View>
			<View style={styles.grow}>
				<Text style={styles.endHead} numberOfLines={2}>
					<Text style={styles.endState}>{look.head}</Text>
					{`  ${data.ask.title}`}
				</Text>
				{look.lines.map((line) => (
					<Text key={line} style={styles.small}>
						{line}
					</Text>
				))}
				{look.quote ? <Text style={styles.quote}>{look.quote}</Text> : null}
				{lost ? (
					<Text style={styles.small} accessibilityLiveRegion="polite">
						{answeredElsewhereText(data.end, now)}
					</Text>
				) : null}
				{anyway ? (
					<View style={styles.anyway}>
						<Button
							label={ACTION_CARD_WORDS.doneAnyway}
							small
							disabled={state.state === "sending"}
							hint={t(
								"Tells the agent you did it after all. It decides whether to switch."
							)}
							onPress={() => submit(doneAnswer())}
						/>
					</View>
				) : null}
				{state.state === "sending" ? <Text style={styles.small}>{sending}</Text> : null}
				{state.state === "sent" ? <Text style={styles.small}>{t("Sent")}</Text> : null}
				{state.state === "failed" ? (
					<Text style={styles.wrong}>{state.message}</Text>
				) : null}
			</View>
			<Text style={styles.endAt}>{formatClock(look.at)}</Text>
		</View>
	);
};

const styles = StyleSheet.create({
	anyway: { flexDirection: "row", marginTop: 6 },
	card: { borderWidth: StyleSheet.hairlineWidth, gap: 10 },
	inboxCard: { borderRadius: radius.md, backgroundColor: color.card, padding: 10 },
	feedCard: { borderRadius: 10, padding: 12 },
	top: { gap: 6 },
	head: { flexDirection: "row", alignItems: "flex-start", gap: 9 },
	grow: { flex: 1, minWidth: 0 },
	agent: { flex: 1, minWidth: 0, color: color.mutedForeground, fontSize: size.meta },
	label: { fontSize: size.tiny, fontWeight: "500" },
	title: { color: color.foregroundStrong, fontSize: size.body, fontWeight: "600" },
	side: { fontSize: size.tiny, fontVariant: ["tabular-nums"] },
	fallback: { gap: 6 },
	track: { height: 3, borderRadius: 2, backgroundColor: color.track, overflow: "hidden" },
	bar: { height: 3 },
	meta: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
	pill: {
		flexDirection: "row",
		alignItems: "center",
		gap: 5,
		maxWidth: "100%",
		paddingHorizontal: 8,
		paddingVertical: 2,
		borderRadius: 999,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.border,
		backgroundColor: tint(color.background, 0.6),
	},
	pillText: { color: color.secondaryForeground, fontSize: size.tiny, flexShrink: 1 },
	link: { fontSize: size.meta, fontWeight: "500" },
	why: { color: color.mutedForeground, fontSize: size.meta, lineHeight: 17 },
	line: { flexDirection: "row", alignItems: "center", gap: 7 },
	body: { color: color.foreground, fontSize: size.meta },
	small: { color: color.mutedForeground, fontSize: size.tiny },
	field: { gap: 5 },
	fieldLabel: { fontSize: size.tiny, fontWeight: "500" },
	input: { fontSize: size.small, backgroundColor: color.background },
	mono: { fontFamily: font.mono },
	wrong: { color: color.errorText, fontSize: size.meta },
	buttons: { gap: 6 },
	row: { flexDirection: "row", gap: 6 },
	ended: {
		flexDirection: "row",
		alignItems: "flex-start",
		gap: 9,
		paddingHorizontal: 12,
		paddingVertical: 8,
		borderRadius: 10,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.border,
		backgroundColor: color.subpanel,
	},
	endMark: { height: 18, justifyContent: "center" },
	endHead: { color: color.mutedForeground, fontSize: size.meta, lineHeight: 18 },
	endState: { color: color.foreground, fontWeight: "600" },
	quote: {
		marginTop: 4,
		paddingLeft: 8,
		borderLeftWidth: 2,
		borderLeftColor: color.border,
		color: color.foreground,
		fontSize: size.meta,
	},
	endAt: { color: color.subtleForeground, fontSize: size.tiny, lineHeight: 18 },
});
