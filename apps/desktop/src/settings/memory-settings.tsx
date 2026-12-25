// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Memory card in General: how long an agent pane you can't see keeps
// its feed in this app's memory. Each device's own memory settings are on
// its tab, under Resources.

import { SettingPicker } from "./setting-picker";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { LINGER_LABEL, lingerNote, lingerOptions } from "@maxhq/shared/settings/linger";

import { Row, Section } from "./controls";
import { setLinger, useLingerMinutes } from "./linger-prefs";

/** The card's headings and labels, for the settings search. */
export const MEMORY_TERMS: readonly string[] = ["Memory", LINGER_LABEL];

/** The Memory card. */
export const MemorySettingsSection = () => {
	useI18n();
	const minutes = useLingerMinutes();
	return (
		<Section title={translate("Memory")}>
			<Row title={translate(LINGER_LABEL)} sub={lingerNote()}>
				<SettingPicker
					label={translate(LINGER_LABEL)}
					value={String(minutes)}
					options={lingerOptions(minutes)}
					onChange={(value) => setLinger(Number(value))}
				/>
			</Row>
		</Section>
	);
};
