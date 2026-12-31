// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A prompt an agent is waiting on, laid out as the desktop's waiting card:
// what it asks and why, when the agent says, the full command in a box,
// which a tap opens in full, the edit it asks about, the yes buttons, and a
// box for a reason with the no on its end. When the agent wants no as the
// default, the no leads the buttons instead. A question shows each of its
// questions with their options and a box for your own answer, and Dismiss
// beside its submit button skips them and stops the turn. A card that asks
// for your consent, or about an agent reaching past its grant, lays itself
// out, as does one about access the agent doesn't have. What you tick and
// type stays when the card goes, until it's answered, but a secret goes with
// its card. Once it's answered it says how, and an answer that came too late
// says so.

import { useI18n } from "@maxhq/shared/i18n";

import * as Haptics from "expo-haptics";
import { type ReactNode, useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import {
	type Choice,
	denyAnswer,
	lateText,
	NO_CHOICE,
	questionsAnswer,
	SECRET_ASKED,
	type SendState,
	toggled,
} from "@maxhq/shared/agent-view/answer";
import { DISMISS, dismissSent, SKIP_WORDS } from "@maxhq/shared/agent-view/dismiss";
import { accessOf } from "@maxhq/shared/agent-access/access-card";
import { moveOf } from "@maxhq/shared/agent-access/move-card";
import { reachOf } from "@maxhq/shared/agent-access/reach-card";
import { nameOf } from "@maxhq/shared/folders/path";
import type { FileEdit, Question, Vendor } from "@maxhq/shared/bindings";
import { useNow } from "@maxhq/shared/lib/clock";
import { formatAgoShort, showHidden } from "@maxhq/shared/status/format";
import { VENDOR_NAME } from "@maxhq/shared/status/usage";

import { color, font, radius, size, tint } from "../../theme";
import { Button } from "../../ui/Button";
import { CodeWords } from "../../ui/CodeWords";
import { ActivityDot } from "../../ui/Dot";
import { AttachedField, Input } from "../../ui/Field";
import { StillCard } from "../../ui/StillCard";
import { PatchView } from "../agent/PatchView";
import { AccessBlock } from "./AccessBlock";
import { ConsentBlock } from "./ConsentBlock";
import { typedAnswers, useTyped } from "./kept";
import { DETAIL_LINES, moreBelow, type Prompt } from "./prompt";
import { usePromptTones } from "./prompt-prefs";
import { MoveBlock } from "./MoveBlock";
import { ReachBlock } from "./ReachBlock";
import { useAnswer } from "./use-answer";

/** Where a question card offers Dismiss, and why it's off, when it is. */
export type Dismissal = { readonly blocked: string | null };

export const AttentionCard = ({
	prompt,
	vendor,
	title,
	place,
	tag,
	end,
	onOpen,
	changes,
	dismiss,
	lasting = false,
	readOnly = false,
}: {
	prompt: Prompt;
	vendor: Vendor;
	/** The agent's title, set in the inbox, where the card sits among others. */
	title?: string;
	/** The device the agent runs on. */
	place?: string;
	/** The tag naming the agent's Mac, while several Macs show together. */
	tag?: ReactNode;
	/** What ends the card's first line, such as its Dismiss in the list. */
	end?: ReactNode;
	onOpen?: () => void;
	/** The edit it asks about, when it asks to change files. */
	changes?: readonly FileEdit[] | null;
	/** Set where its questions can be dismissed: in the feed of an agent MaxHQ runs. */
	dismiss?: Dismissal;
	/**
	 * Whether the agent's device takes this phone's gated requests, so a
	 * card about an agent's reach or access offers Always.
	 */
	lasting?: boolean;
	/** Set for a session in a terminal, which MaxHQ can't answer, so the card only shows its choices. */
	readOnly?: boolean;
}) => {
	const { t } = useI18n();

	const tone = usePromptTones().question;
	const now = useNow(60_000);
	const { state, submit, sending } = useAnswer(prompt.attention);
	// Whether the last thing sent was Dismiss, which stops the turn rather than answer.
	const [skipping, setSkipping] = useState(false);
	// You feel whether an answer went, without looking.
	useEffect(() => {
		const { Success, Warning } = Haptics.NotificationFeedbackType;
		if (state.state === "sent") void Haptics.notificationAsync(Success);
		if (state.state === "failed") void Haptics.notificationAsync(Warning);
	}, [state.state]);
	const [typed, type] = useTyped(prompt.attention);
	const setText = (text: string) => type({ text });
	// The answers to questions that ask for a secret, which are never kept.
	const [secrets, setSecrets] = useState<Readonly<Record<string, Choice>>>({});
	const choices = { ...typed.choices, ...secrets };
	const over = prompt.decided !== null || state.state === "sent" || state.state === "late";
	useEffect(() => {
		if (over) typedAnswers.drop(prompt.attention);
	}, [over, prompt.attention]);
	const [full, setFull] = useState(false);
	const [lines, setLines] = useState(0);
	const busy = state.state === "sending" || state.state === "sent";
	const waits = prompt.decided === null && state.state !== "late" && state.state !== "sent";
	const open = waits && !readOnly;
	const questions =
		prompt.questions.length > 0 ? questionsAnswer(prompt.questions, choices) : null;
	const choose = ({ id, secret }: Question, choice: Choice) =>
		secret
			? setSecrets((all) => ({ ...all, [id]: choice }))
			: type({ choices: { [id]: choice } });
	// A card that asks for your consent lays itself out, with its own buttons.
	const [first] = prompt.questions;
	const consent = first?.consent ?? null;
	const reach = first ? reachOf(first) : null;
	const access = first ? accessOf(first) : null;
	const move = first ? moveOf(first) : null;
	const inbox = title !== undefined;
	const ago = prompt.since !== null ? formatAgoShort(prompt.since, now) : null;
	const waiting =
		ago === null || ago === t("now")
			? t("{{vendor}} is waiting", { vendor: VENDOR_NAME[vendor] })
			: t("{{vendor}} is waiting, {{time}}", { vendor: VENDOR_NAME[vendor], time: ago });
	const where =
		prompt.folder !== null
			? place
				? t("In {{folder}} on {{device}}.", {
						folder: nameOf(prompt.folder),
						device: place,
					})
				: t("In {{folder}}.", { folder: nameOf(prompt.folder) })
			: inbox && place
				? t("On {{device}}.", { device: place })
				: null;

	const words = prompt.permission ? <CodeWords text={prompt.title} /> : prompt.title;
	return (
		<StillCard
			style={[
				styles.card,
				inbox ? styles.inboxCard : styles.feedCard,
				// Questions take the color picked for them in Settings.
				inbox
					? { borderColor: tint(tone.accent, 0.4) }
					: {
							borderColor: tint(tone.accent, 0.45),
							backgroundColor: tint(tone.accent, 0.07),
						},
			]}
			accessibilityLabel={prompt.permission ? t("Permission request") : t("Question")}
		>
			<Pressable
				disabled={!onOpen}
				onPress={onOpen}
				accessibilityRole={onOpen ? "link" : undefined}
				style={styles.top}
			>
				<View style={styles.head}>
					{inbox ? (
						<ActivityDot look="needs_input" surface={color.card} decorative />
					) : null}
					<Text style={styles.title} numberOfLines={inbox ? 1 : 2}>
						{title ?? words}
					</Text>
					{tag}
					{waits ? (
						<Text style={[styles.waiting, { color: tone.text }]}>{waiting}</Text>
					) : null}
					{end}
				</View>
				{prompt.reason ? <Why text={prompt.reason} /> : null}
				{inbox && prompt.detail === null ? (
					<Text style={styles.summary}>{words}</Text>
				) : null}
				{inbox && prompt.detail === null && prompt.clipped && onOpen ? (
					<Text style={styles.where}>{t("Open for the full request.")}</Text>
				) : null}
				{prompt.detail ? (
					<Pressable
						accessibilityRole="button"
						accessibilityState={{ expanded: full }}
						onPress={() => setFull((f) => !f)}
					>
						<Text style={styles.detail} numberOfLines={full ? undefined : DETAIL_LINES}>
							{prompt.command ? <Text style={styles.sign}>$ </Text> : null}
							{prompt.detail}
						</Text>
						{/* Laid out in full behind the box to count its lines. */}
						<Text
							style={[styles.detail, styles.measure]}
							accessibilityElementsHidden
							importantForAccessibility="no-hide-descendants"
							onTextLayout={(event) => setLines(event.nativeEvent.lines.length)}
						>
							{prompt.command ? "$ " : ""}
							{prompt.detail}
						</Text>
						{!full && moreBelow(prompt.detail, lines) ? (
							<Text style={styles.where}>{t("More below. Tap to read it all.")}</Text>
						) : null}
					</Pressable>
				) : null}
				{where ? <Text style={styles.where}>{where}</Text> : null}
			</Pressable>
			{changes ? <PatchView changes={changes} /> : null}
			{waits && readOnly ? <ReadOnlyChoices prompt={prompt} /> : null}
			{open && first && reach ? (
				<ReachBlock
					question={first}
					ask={reach}
					lasting={lasting}
					busy={busy}
					onSubmit={submit}
				/>
			) : open && access ? (
				<AccessBlock ask={access} mayChangeAccess={lasting} busy={busy} onSubmit={submit} />
			) : open && first && move ? (
				<MoveBlock
					question={first}
					ask={move}
					mayChangeAccess={lasting}
					busy={busy}
					onSubmit={submit}
				/>
			) : open && first && consent ? (
				<ConsentBlock question={first} consent={consent} busy={busy} onSubmit={submit} />
			) : open ? (
				prompt.questions.map((question) => (
					<QuestionBlock
						key={question.id}
						question={question}
						choice={choices[question.id] ?? NO_CHOICE}
						onChange={(choice) => choose(question, choice)}
					/>
				))
			) : null}
			{open && prompt.buttons.length > 0 ? (
				<View style={styles.buttons}>
					{prompt.buttons.map(({ option, tone }) => (
						<Button
							key={option.id}
							label={option.label}
							tone={tone}
							grow={1}
							whole
							disabled={busy}
							onPress={() => submit({ type: "option", id: option.id })}
						/>
					))}
				</View>
			) : null}
			{open && prompt.deny ? (
				<AttachedField
					value={typed.text}
					onChange={setText}
					placeholder={t("Why not, or what to do instead")}
					label={vendor === "codex" ? t("Reason for declining") : t("Reason for denying")}
					button={prompt.deny.label}
					danger
					disabled={busy}
					onSubmit={() => prompt.deny && submit(denyAnswer(prompt.deny, typed.text))}
				/>
			) : open && prompt.acceptsText ? (
				<AttachedField
					value={typed.text}
					onChange={setText}
					placeholder={
						prompt.permission ? t("Or say what to do instead") : t("Your answer")
					}
					label={t("Your answer")}
					button={t("Send")}
					disabled={busy}
					needsText
					onSubmit={() => submit({ type: "text", text: typed.text.trim() })}
				/>
			) : null}
			{open && prompt.questions.length > 0 && !consent ? (
				<View style={styles.buttons}>
					<Button
						label={t("Submit answers")}
						tone="primary"
						grow={1}
						disabled={busy || questions === null}
						onPress={() => {
							if (!questions) return;
							setSkipping(false);
							submit(questions);
						}}
					/>
					{dismiss ? (
						<Button
							label={SKIP_WORDS.dismiss}
							hint={dismiss.blocked ?? SKIP_WORDS.dismissTip}
							disabled={busy || dismiss.blocked !== null}
							onPress={() => {
								setSkipping(true);
								submit(DISMISS);
							}}
						/>
					) : null}
				</View>
			) : null}
			{open && prompt.questions.length > 0 && !consent && dismiss?.blocked ? (
				<Text style={styles.where}>{dismiss.blocked}</Text>
			) : null}
			{open &&
			prompt.buttons.length === 0 &&
			prompt.questions.length === 0 &&
			!prompt.acceptsText &&
			onOpen ? (
				<Text style={styles.note}>{t("Open the agent to answer.")}</Text>
			) : null}
			<Outcome
				decided={prompt.decided}
				state={state}
				now={now}
				sending={sending}
				sent={skipping ? dismissSent(vendor) : null}
			/>
			{state.state === "failed" ? <Text style={styles.failed}>{state.message}</Text> : null}
		</StillCard>
	);
};

/** A prompt's choices as plain chips, for a session that takes its answer in its terminal. */
const ReadOnlyChoices = ({ prompt }: { prompt: Prompt }) => {
	const { t } = useI18n();
	const options = [
		...prompt.buttons.map(({ option }) => option),
		...(prompt.deny ? [prompt.deny] : []),
	];
	return (
		<>
			{prompt.questions.map((question) => (
				<View key={question.id} style={styles.question}>
					{question.header ? <Text style={styles.header}>{question.header}</Text> : null}
					<Text style={styles.summary}>{question.text}</Text>
					<Chips labels={question.options.map((option) => option.label)} />
				</View>
			))}
			<Chips labels={options.map((option) => option.label)} />
			<Text style={styles.where}>
				{t("Answer it in the terminal. MaxHQ can't answer a session it doesn't hold.")}
			</Text>
		</>
	);
};

const Chips = ({ labels }: { labels: readonly string[] }) =>
	labels.length > 0 ? (
		<View style={styles.buttons}>
			{labels.map((label) => (
				<View key={label} style={styles.chip}>
					<Text style={styles.chipText}>{showHidden(label)}</Text>
				</View>
			))}
		</View>
	) : null;

/** A reason shows this many lines until a tap. */
const WHY_LINES = 3;

/** Why the agent's CLI asks, a few lines until a tap opens it in full. */
const Why = ({ text }: { text: string }) => {
	const { t } = useI18n();
	const [full, setFull] = useState(false);
	const [lines, setLines] = useState(0);
	const line = t("Why it asks: {{reason}}", { reason: text });
	return (
		<Pressable
			accessibilityRole="button"
			accessibilityState={{ expanded: full }}
			onPress={() => setFull((f) => !f)}
		>
			<Text style={styles.why} numberOfLines={full ? undefined : WHY_LINES}>
				{line}
			</Text>
			{/* Laid out in full behind the line to count its lines. */}
			<Text
				style={[styles.why, styles.measure]}
				accessibilityElementsHidden
				importantForAccessibility="no-hide-descendants"
				onTextLayout={(event) => setLines(event.nativeEvent.lines.length)}
			>
				{line}
			</Text>
			{!full && lines > WHY_LINES ? (
				<Text style={styles.where}>{t("More below. Tap to read it all.")}</Text>
			) : null}
		</Pressable>
	);
};

const Outcome = ({
	decided,
	state,
	now,
	sending,
	sent,
}: {
	decided: string | null;
	state: SendState;
	now: number;
	/** What to say while it's on its way. */
	sending: string;
	/** What to say once it went, when that isn't just "Sent". */
	sent: string | null;
}) => {
	const { t } = useI18n();

	// An answer that lost says where and when the first came from.
	const line =
		state.state === "late"
			? lateText(state, now)
			: decided
				? decided
				: state.state === "sent"
					? (sent ?? t("Sent"))
					: state.state === "sending"
						? sending
						: null;
	if (!line) return null;
	return (
		<Text accessibilityRole="text" accessibilityLiveRegion="polite" style={styles.note}>
			{line}
		</Text>
	);
};

const QuestionBlock = ({
	question,
	choice,
	onChange,
}: {
	question: Question;
	choice: Choice;
	onChange: (choice: Choice) => void;
}) => {
	const { t } = useI18n();
	return (
		<View style={styles.question}>
			{question.header ? <Text style={styles.header}>{question.header}</Text> : null}
			<Text style={styles.summary}>{question.text}</Text>
			{question.options.map((option) => {
				const picked = choice.values.includes(option.label);
				return (
					<Pressable
						key={option.label}
						accessibilityRole={question.multi ? "checkbox" : "radio"}
						accessibilityState={{ checked: picked }}
						onPress={() => onChange(toggled(question, choice, option.label))}
						style={[styles.option, picked && styles.picked]}
					>
						<Text style={styles.optionLabel}>{option.label}</Text>
						{option.description ? (
							<Text style={styles.where}>{option.description}</Text>
						) : null}
					</Pressable>
				);
			})}
			{question.other ? (
				<Input
					value={choice.other}
					onChangeText={(other) =>
						onChange({ values: question.multi ? choice.values : [], other })
					}
					placeholder={t("Your own answer")}
					accessibilityLabel={t("Your own answer")}
					secureTextEntry={question.secret}
					autoCapitalize={question.secret ? "none" : "sentences"}
					style={styles.other}
				/>
			) : null}
			{question.other && question.secret ? (
				<Text style={styles.where}>{t(SECRET_ASKED)}</Text>
			) : null}
		</View>
	);
};

const styles = StyleSheet.create({
	card: { borderWidth: StyleSheet.hairlineWidth, gap: 10 },
	inboxCard: { borderRadius: radius.md, backgroundColor: color.card, padding: 10 },
	feedCard: { borderRadius: 10, padding: 12 },
	top: { gap: 6 },
	head: { flexDirection: "row", alignItems: "center", gap: 9 },
	title: {
		flex: 1,
		minWidth: 0,
		color: color.foregroundStrong,
		fontSize: size.body,
		fontWeight: "600",
	},
	waiting: { fontSize: size.tiny },
	summary: { color: color.foreground, fontSize: size.small },
	why: { color: color.mutedForeground, fontSize: size.meta, lineHeight: 17 },
	detail: {
		color: color.foreground,
		fontFamily: font.mono,
		fontSize: size.meta,
		lineHeight: 18,
		paddingHorizontal: 10,
		paddingVertical: 8,
		borderRadius: radius.sm,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.border,
		backgroundColor: color.background,
		overflow: "hidden",
	},
	measure: { position: "absolute", left: 0, right: 0, opacity: 0 },
	sign: { color: color.mutedForeground },
	where: { color: color.mutedForeground, fontSize: size.tiny },
	buttons: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
	chip: {
		maxWidth: "100%",
		paddingHorizontal: 8,
		paddingVertical: 4,
		borderRadius: radius.sm,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.input,
	},
	chipText: { color: color.secondaryForeground, fontSize: size.meta },
	question: { gap: 8 },
	header: { color: color.mutedForeground, fontSize: size.meta, fontWeight: "600" },
	option: {
		minHeight: 44,
		justifyContent: "center",
		paddingHorizontal: 10,
		paddingVertical: 8,
		borderRadius: radius.sm,
		borderColor: color.input,
		borderWidth: StyleSheet.hairlineWidth,
		backgroundColor: color.secondary,
	},
	picked: { borderColor: tint(color.primary, 0.6), backgroundColor: tint(color.primary, 0.14) },
	optionLabel: { color: color.foreground, fontSize: size.small },
	other: { fontSize: size.small, backgroundColor: color.background },
	note: { color: color.mutedForeground, fontSize: size.meta },
	failed: { color: color.errorText, fontSize: size.meta },
});
