// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Colors card in Notifications: what questions and actions that wait on
// you are drawn in, from the app's palette or a color of your own, with both
// cards drawn in the light and the dark theme as you pick.

import { ClipboardCheck, MessageCircleQuestionMark, Plus } from "lucide-react";

import { ACCENT, PrimaryButton, WaitingCard } from "@/agent-view/items/card";
import { setPromptPrefs, usePromptPrefs } from "@/app/prompt-prefs";
import { useTheme } from "@/app/theme";
import { themeStyle } from "@/app/theme-tokens";
import { cn } from "@/lib/utils";

import { ACTION_WORDS } from "@maxhq/shared/actions/actions";
import { PROMPT_SLOTS, type PromptSlot } from "@maxhq/shared/actions/colors";
import {
	PROMPT_PREF_WORDS,
	PROMPT_SWATCHES,
	type PromptColor,
	promptColorIn,
	swatchText,
} from "@maxhq/shared/actions/settings";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { COLORS_RESET, defaultColors } from "@maxhq/shared/settings/prompt-prefs";
import type { Theme } from "@maxhq/shared/theme/theme";

import { Row, Section } from "./controls";
import { ResetRow } from "./preset-pick";

/** The card's labels, as their keys, for the settings search and the guide. */
export const COLORS_TERMS: readonly string[] = [
	"Questions",
	"Actions",
	"Custom…",
	"Preview",
	"Reset to default",
];

/** The row of swatches for one prompt, and a color of your own after them. */
const SwatchPicker = ({
	label,
	value,
	theme,
	onPick,
}: {
	label: string;
	value: PromptColor;
	theme: Theme;
	onPick: (color: PromptColor) => void;
}) => {
	useI18n();
	const custom = value.startsWith("#");
	return (
		<div role="radiogroup" aria-label={label} className="flex items-center gap-1.5">
			{PROMPT_SWATCHES.map((swatch) => {
				const on = value === swatch.name;
				return (
					<button
						key={swatch.name}
						type="button"
						role="radio"
						aria-checked={on}
						aria-label={swatchText(swatch.name)}
						title={swatchText(swatch.name)}
						onClick={() => onPick(swatch.name)}
						className={cn(
							"grid size-[22px] cursor-pointer place-items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring",
							on
								? "ring-2 ring-foreground-strong/70 ring-offset-2 ring-offset-card"
								: ""
						)}
					>
						<span
							aria-hidden
							className="size-4 rounded-full"
							style={{ backgroundColor: swatch[theme] }}
						/>
					</button>
				);
			})}
			<label
				title={PROMPT_PREF_WORDS.custom}
				className={cn(
					"relative grid size-[22px] cursor-pointer place-items-center rounded-full focus-within:ring-2 focus-within:ring-ring",
					custom && "ring-2 ring-foreground-strong/70 ring-offset-2 ring-offset-card"
				)}
			>
				<span
					aria-hidden
					className="grid size-4 place-items-center rounded-full border border-dashed border-muted-foreground text-muted-foreground"
					style={custom ? { backgroundColor: value, borderStyle: "solid" } : undefined}
				>
					{custom ? null : <Plus size={10} strokeWidth={2.6} />}
				</span>
				<input
					type="color"
					aria-label={`${label}, ${PROMPT_PREF_WORDS.custom}`}
					value={custom ? value : promptColorIn(value, theme)}
					onChange={(event) => onPick(event.target.value.toLowerCase() as PromptColor)}
					className="absolute inset-0 size-full cursor-pointer opacity-0"
				/>
			</label>
		</div>
	);
};

/** The two cards as they look now, in one theme. */
const PreviewPane = ({ theme }: { theme: Theme }) => {
	useI18n();
	return (
		<div
			style={themeStyle(theme)}
			className="flex min-w-0 flex-1 flex-col gap-2 rounded-[9px] border border-border bg-background p-2.5 text-foreground"
		>
			<span className="text-[10.5px] font-[600] tracking-[0.04em] text-muted-foreground uppercase">
				{theme === "light" ? translate("Light") : translate("Dark")}
			</span>
			<WaitingCard
				label={translate("A question for you")}
				icon={<MessageCircleQuestionMark size={15} strokeWidth={1.9} aria-hidden />}
				title={translate("A question for you")}
				name="Claude"
				since={null}
				still
			>
				<p className="text-[12px] text-foreground">
					{translate("Which runner should the login test use?")}
				</p>
			</WaitingCard>
			<WaitingCard
				label={ACTION_WORDS.card}
				lead={ACTION_WORDS.card}
				accent="action"
				icon={<ClipboardCheck size={15} strokeWidth={1.9} aria-hidden />}
				title={translate("Plug your iPhone into this Mac")}
				name="Claude"
				since={null}
				still
			>
				<div className="flex items-center gap-2">
					<span
						className={cn(
							"inline-flex h-5 items-center rounded-full border border-prompt-action/40 bg-prompt-action/12 px-2 text-[11.5px] font-semibold",
							ACCENT.action.text
						)}
					>
						{ACTION_WORDS.required}
					</span>
					<PrimaryButton hint={false}>{ACTION_WORDS.done}</PrimaryButton>
				</div>
			</WaitingCard>
		</div>
	);
};

/** The Colors card: what questions and actions are drawn in, on this Mac. */
export const ColorsCard = () => {
	useI18n();
	const prefs = usePromptPrefs();
	const theme = useTheme();
	const words: Record<PromptSlot, { title: string; hint: string }> = {
		question: {
			title: PROMPT_PREF_WORDS.questionColor,
			hint: PROMPT_PREF_WORDS.questionColorHint,
		},
		action: { title: PROMPT_PREF_WORDS.actionColor, hint: PROMPT_PREF_WORDS.actionColorHint },
	};
	return (
		<Section title={translate("Colors")} hint={translate("Green and orange by default")}>
			{PROMPT_SLOTS.map((slot) => (
				<Row key={slot} title={words[slot].title} sub={words[slot].hint}>
					<SwatchPicker
						label={words[slot].title}
						value={prefs[slot]}
						theme={theme}
						onPick={(color) => setPromptPrefs({ ...prefs, [slot]: color })}
					/>
				</Row>
			))}
			<div
				role="group"
				aria-label={translate("Preview")}
				// The cards only show; nothing in them takes a click or the focus.
				inert
				className="flex gap-2.5 border-t border-sidebar-border px-4 py-3"
			>
				<PreviewPane theme="light" />
				<PreviewPane theme="dark" />
			</div>
			<ResetRow
				disabled={defaultColors(prefs)}
				onReset={() => setPromptPrefs({ ...prefs, ...COLORS_RESET })}
			/>
		</Section>
	);
};
