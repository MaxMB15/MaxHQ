// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { INTERFACE_SIZES, setInterfaceSize, useInterfaceSize } from "@/app/interface-size";
import { setThemeChoice, useThemeChoice } from "@/app/theme";
import { keyHint, SHORTCUTS } from "@/layout/shortcuts";
import { formatNumber, t, type LanguageChoice, useI18n } from "@maxhq/shared/i18n";
import type { ThemeChoice } from "@maxhq/shared/theme/theme";

import { Row, Section } from "./controls";
import { type Choice, SettingPicker } from "./setting-picker";

const LANGUAGE_OPTIONS: readonly Choice<LanguageChoice>[] = [
	{
		value: "en",
		get label() {
			return t("English");
		},
	},
	{
		value: "nl",
		get label() {
			return t("Nederlands");
		},
	},
	{
		value: "de",
		get label() {
			return t("Deutsch");
		},
	},
	{
		value: "fr",
		get label() {
			return t("Français");
		},
	},
	{
		value: "es",
		get label() {
			return t("Español");
		},
	},
];

const SIZE_OPTIONS: readonly Choice<string>[] = INTERFACE_SIZES.map((size) => ({
	value: String(size),
	get label() {
		return formatNumber(size / 100, { style: "percent" });
	},
}));

/** The page's headings and labels, for the settings search. */
export const APPEARANCE_TERMS: readonly string[] = [
	"Colors",
	"Theme",
	"System",
	"Light",
	"Dark",
	"Language",
	"Interface language",
	...LANGUAGE_OPTIONS.map((option) => option.label),
	"Interface size",
];

/** The Appearance card: the theme, the interface language and its size. */
export const AppearanceSettingsPage = () => {
	const { t, choice: languageChoice, setLanguageChoice } = useI18n();
	const choice = useThemeChoice();
	const size = useInterfaceSize();
	const themes: readonly Choice<ThemeChoice>[] = [
		{ value: "system", label: t("System") },
		{ value: "light", label: t("Light") },
		{ value: "dark", label: t("Dark") },
	];
	return (
		<Section title={t("Appearance")}>
			<Row
				title={t("Theme")}
				sub={t(
					"Light or dark. System follows the Mac's appearance as it changes through the day."
				)}
			>
				<SettingPicker
					label={t("Theme")}
					value={choice}
					options={themes}
					onChange={setThemeChoice}
				/>
			</Row>
			<Row
				title={t("Interface language")}
				sub={t("System follows this device's language. Changes apply immediately.")}
			>
				<SettingPicker
					label={t("Language")}
					value={languageChoice}
					options={[{ value: "system", label: t("System") }, ...LANGUAGE_OPTIONS]}
					onChange={setLanguageChoice}
				/>
			</Row>
			<Row
				title={t("Interface size")}
				sub={t(
					"Text and everything around it. {{larger}}, {{smaller}} and {{actual}} change it from anywhere. A window that's too small for it shows everything smaller.",
					{
						larger: keyHint(SHORTCUTS.larger),
						smaller: keyHint(SHORTCUTS.smaller),
						actual: keyHint(SHORTCUTS.actualSize),
					}
				)}
			>
				<SettingPicker
					label={t("Interface size")}
					value={String(size)}
					options={SIZE_OPTIONS}
					onChange={(picked) => setInterfaceSize(Number(picked))}
				/>
			</Row>
		</Section>
	);
};
