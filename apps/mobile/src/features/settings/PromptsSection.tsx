// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Prompts page: the colors of questions and of actions an agent asks
// you to do, each a row of the app's swatches with Custom… for a color of
// your own, over a preview of both cards in the colors picked; then how a
// new action's row pulses and what Later offers. They change only how this
// phone shows prompts, so they stay on it, and the Mac keeps its own. Each
// change saves as you make it, and each card has Reset to default.

import { useI18n } from "@maxhq/shared/i18n";

import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { ACTION_WORDS } from "@maxhq/shared/actions/actions";
import {
	PROMPT_PREF_WORDS,
	PROMPT_SWATCHES,
	type PromptColor,
	pulseOptions,
	swatchText,
} from "@maxhq/shared/actions/settings";
import { formatSpanShort } from "@maxhq/shared/status/format";
import { LATER_PRESETS, MOST_LATER, RANGES } from "@maxhq/shared/settings/custom-number";
import {
	COLORS_RESET,
	defaultColors,
	defaultTiming,
	hourOptions,
	isCustomColor,
	TIMING_RESET,
	typedColor,
} from "@maxhq/shared/settings/prompt-prefs";
import { VENDOR_NAME } from "@maxhq/shared/status/usage";

import { color, radius, size, tint } from "../../theme";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { Check, CircleQuestionMark, ClipboardCheck } from "../../ui/glyphs";
import { keepPromptPrefs, usePromptPrefs, usePromptTones } from "../attention/prompt-prefs";
import type { PromptTone } from "../attention/prompt-tones";
import { Buttons, CardBody } from "../devices/section";
import { TextField } from "../tasks/fields";
import { PresetRow } from "./custom-value";
import { PickRow } from "./device-parts";
import { TimeList } from "./time-list";

const MINUTE = 60_000;

/** Where a custom color shows before one is typed. */
const SAMPLE_HEX = "#f27b35";

/** A field for a color of your own, under its row of swatches. */
const ColorField = ({
	label,
	picked,
	onSave,
	onCancel,
}: {
	label: string;
	picked: PromptColor;
	onSave: (picked: PromptColor) => void;
	onCancel: () => void;
}) => {
	const { t } = useI18n();
	const [text, setText] = useState(() => (isCustomColor(picked) ? picked : ""));
	const [wrong, setWrong] = useState(false);
	const save = () => {
		const typed = typedColor(text);
		if (typed === null) setWrong(true);
		else onSave(typed);
	};
	return (
		<>
			<TextField
				label={label}
				value={text}
				onChange={(next) => {
					setText(next);
					setWrong(false);
				}}
				placeholder={SAMPLE_HEX}
				mono
			/>
			<Text
				accessibilityRole={wrong ? "alert" : undefined}
				style={wrong ? styles.wrong : styles.hint}
			>
				{t("A color as #rrggbb, such as {{sample}}.", { sample: SAMPLE_HEX })}
			</Text>
			<View style={styles.fieldButtons}>
				<Button label={t("Cancel")} grow={1} onPress={onCancel} />
				<Button label={t("Save")} tone="primary" grow={1} onPress={save} />
			</View>
		</>
	);
};

/** One prompt's color: its label and hint, its swatches, and Custom…. */
const ColorRow = ({
	label,
	hint,
	picked,
	onPick,
}: {
	label: string;
	hint: string;
	picked: PromptColor;
	onPick: (picked: PromptColor) => void;
}) => {
	const { t } = useI18n();
	const [typing, setTyping] = useState(false);
	const custom = isCustomColor(picked);
	return (
		<CardBody>
			<Text style={styles.label}>{label}</Text>
			<Text style={styles.hint}>{hint}</Text>
			<View style={styles.swatches} accessibilityRole="radiogroup" accessibilityLabel={label}>
				{PROMPT_SWATCHES.map((swatch) => {
					const on = swatch.name === picked;
					return (
						<Pressable
							key={swatch.name}
							accessibilityRole="radio"
							accessibilityLabel={swatchText(swatch.name)}
							accessibilityState={{ checked: on }}
							hitSlop={6}
							onPress={() => {
								setTyping(false);
								onPick(swatch.name);
							}}
							style={[
								styles.swatch,
								{ backgroundColor: swatch.dark },
								on && styles.picked,
							]}
						>
							{on ? (
								<Check size={15} strokeWidth={3} color={color.background} />
							) : null}
						</Pressable>
					);
				})}
				<Pressable
					accessibilityRole="radio"
					accessibilityLabel={t("Custom…")}
					accessibilityState={{ checked: custom, expanded: typing }}
					hitSlop={6}
					onPress={() => setTyping((open) => !open)}
					style={({ pressed }) => [
						styles.custom,
						custom && styles.picked,
						pressed && styles.pressed,
					]}
				>
					{custom ? <View style={[styles.dot, { backgroundColor: picked }]} /> : null}
					<Text style={styles.customLabel}>{t("Custom…")}</Text>
				</Pressable>
			</View>
			{typing ? (
				<ColorField
					label={label}
					picked={picked}
					onCancel={() => setTyping(false)}
					onSave={(typed) => {
						setTyping(false);
						onPick(typed);
					}}
				/>
			) : null}
		</CardBody>
	);
};

/** A small card in a prompt's colors: its frame, its icon, and the words on its tint. */
const Sample = ({
	tone,
	icon,
	label,
	title,
	since,
	pill,
}: {
	tone: PromptTone;
	icon: "question" | "action";
	/** The small line over the title, for an action. */
	label?: string;
	title: string;
	since: string;
	pill?: string;
}) => {
	const Icon = icon === "question" ? CircleQuestionMark : ClipboardCheck;
	return (
		<View
			style={[
				styles.sample,
				{ borderColor: tint(tone.accent, 0.45), backgroundColor: tint(tone.accent, 0.07) },
			]}
		>
			<View style={styles.sampleHead}>
				<Icon size={16} strokeWidth={2} color={tone.accent} />
				<View style={styles.sampleText}>
					{label ? (
						<Text style={[styles.sampleLabel, { color: tone.text }]}>{label}</Text>
					) : null}
					<Text style={styles.sampleTitle} numberOfLines={2}>
						{title}
					</Text>
				</View>
				<Text style={[styles.sampleSince, { color: tone.text }]}>{since}</Text>
			</View>
			{pill ? (
				<Text
					style={[styles.pill, { borderColor: tint(tone.accent, 0.4), color: tone.text }]}
				>
					{pill}
				</Text>
			) : null}
		</View>
	);
};

/** Both cards in the colors picked, as the agent's feed shows them. */
const Preview = () => {
	const { t } = useI18n();
	const tones = usePromptTones();
	const waiting = (minutes: number) =>
		t("{{vendor}} is waiting, {{time}}", {
			vendor: VENDOR_NAME.claude,
			time: formatSpanShort(minutes * MINUTE),
		});
	return (
		<CardBody>
			<Text style={styles.label}>{t("Preview")}</Text>
			<View
				style={styles.samples}
				accessibilityElementsHidden
				importantForAccessibility="no-hide-descendants"
			>
				<Sample
					tone={tones.question}
					icon="question"
					title={t("Which runner should the login test use?")}
					since={waiting(2)}
				/>
				<Sample
					tone={tones.action}
					icon="action"
					label={ACTION_WORDS.card}
					title={t("Plug your iPhone into this Mac")}
					since={waiting(4)}
					pill={ACTION_WORDS.required}
				/>
			</View>
		</CardBody>
	);
};

const ColorsCard = () => {
	const { t } = useI18n();
	const prefs = usePromptPrefs((all) => all);
	return (
		<Card title={t("Colors")} note={t("On this phone only. The Mac keeps its own.")}>
			<ColorRow
				label={PROMPT_PREF_WORDS.questionColor}
				hint={PROMPT_PREF_WORDS.questionColorHint}
				picked={prefs.question}
				onPick={(question) => keepPromptPrefs({ question })}
			/>
			<ColorRow
				label={PROMPT_PREF_WORDS.actionColor}
				hint={PROMPT_PREF_WORDS.actionColorHint}
				picked={prefs.action}
				onPick={(action) => keepPromptPrefs({ action })}
			/>
			<Preview />
			{defaultColors(prefs) ? null : (
				<CardBody>
					<Buttons>
						<Button
							label={t("Reset to default")}
							small
							onPress={() => keepPromptPrefs(COLORS_RESET)}
						/>
					</Buttons>
				</CardBody>
			)}
		</Card>
	);
};

/** How actions show and wait here: the pulse, what Later offers, and tomorrow's hour. */
const ActionsCard = () => {
	const { t } = useI18n();
	const prefs = usePromptPrefs((all) => all);
	return (
		<Card
			title={PROMPT_PREF_WORDS.actionColor}
			note={t("Each device's own timing for actions is in its settings.")}
		>
			<PresetRow
				label={PROMPT_PREF_WORDS.pulse}
				sub={PROMPT_PREF_WORDS.pulseHint}
				value={prefs.pulseMinutes}
				options={pulseOptions(prefs.pulseMinutes)}
				range={RANGES.pulse}
				off={false}
				onSave={(pulseMinutes) => keepPromptPrefs({ pulseMinutes })}
			/>
			<TimeList
				label={PROMPT_PREF_WORDS.later}
				sub={PROMPT_PREF_WORDS.laterHint}
				times={prefs.laterMinutes}
				presets={LATER_PRESETS}
				range={RANGES.later}
				most={MOST_LATER}
				least={1}
				off={false}
				onChange={(laterMinutes) => keepPromptPrefs({ laterMinutes })}
			/>
			<PickRow
				label={PROMPT_PREF_WORDS.morning}
				sub={t("When Later's choice for tomorrow brings an action back.")}
				value={String(prefs.morningHour)}
				options={hourOptions()}
				off={false}
				onPick={(hour) => keepPromptPrefs({ morningHour: Number(hour) })}
			/>
			{defaultTiming(prefs) ? null : (
				<CardBody>
					<Buttons>
						<Button
							label={t("Reset to default")}
							small
							onPress={() => keepPromptPrefs(TIMING_RESET)}
						/>
					</Buttons>
				</CardBody>
			)}
		</Card>
	);
};

/** The Prompts page's cards. */
export const PromptsSection = () => (
	<>
		<ColorsCard />
		<ActionsCard />
	</>
);

const styles = StyleSheet.create({
	label: { color: color.foreground, fontSize: size.small },
	hint: { color: color.mutedForeground, fontSize: size.meta },
	wrong: { color: color.errorText, fontSize: size.meta },
	fieldButtons: { flexDirection: "row", gap: 10 },
	swatches: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
	swatch: {
		width: 32,
		height: 32,
		borderRadius: 16,
		alignItems: "center",
		justifyContent: "center",
		borderWidth: 2,
		borderColor: "transparent",
	},
	picked: { borderColor: color.foregroundStrong },
	custom: {
		height: 32,
		flexDirection: "row",
		alignItems: "center",
		gap: 6,
		paddingHorizontal: 10,
		borderRadius: 16,
		borderWidth: 2,
		borderColor: color.input,
		backgroundColor: color.secondary,
	},
	pressed: { backgroundColor: color.accent },
	dot: { width: 14, height: 14, borderRadius: 7 },
	customLabel: { color: color.foreground, fontSize: size.meta, fontWeight: "500" },
	samples: { gap: 8 },
	sample: {
		gap: 8,
		padding: 10,
		borderRadius: 10,
		borderWidth: StyleSheet.hairlineWidth,
	},
	sampleHead: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
	sampleText: { flex: 1, minWidth: 0, gap: 1 },
	sampleLabel: { fontSize: size.tiny, fontWeight: "500" },
	sampleTitle: { color: color.foregroundStrong, fontSize: size.small, fontWeight: "600" },
	sampleSince: { fontSize: size.tiny },
	pill: {
		alignSelf: "flex-start",
		paddingHorizontal: 8,
		paddingVertical: 2,
		borderRadius: radius.lg,
		borderWidth: StyleSheet.hairlineWidth,
		fontSize: size.tiny,
		overflow: "hidden",
	},
});
