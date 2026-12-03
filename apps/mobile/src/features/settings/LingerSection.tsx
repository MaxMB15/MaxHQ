// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Memory page: how long a screen you can't see keeps its agent's feed
// in this phone's memory. Each device's own memory settings are on its
// page.

import { useI18n } from "@maxhq/shared/i18n";

import { StyleSheet, Text } from "react-native";
import { useStore } from "zustand";

import { LINGER_LABEL, lingerNote, lingerOptions } from "@maxhq/shared/settings/linger";

import { color, size } from "../../theme";
import { Card, CardRow } from "../../ui/Card";
import { choose } from "../../ui/choose";
import { keepLinger, lingerPref } from "./linger-pref";

export const LingerSection = () => {
	const { t } = useI18n();

	const minutes = useStore(lingerPref, (s) => s.minutes);
	const options = lingerOptions(minutes);
	const current = options.find((option) => option.value === String(minutes));
	return (
		<Card title={t("Memory")}>
			<CardRow
				label={t(LINGER_LABEL)}
				note={lingerNote()}
				onPress={() =>
					choose(
						t(LINGER_LABEL),
						options.map((option) => ({
							label: option.label,
							disabled: option.value === String(minutes),
							pick: () => keepLinger(Number(option.value)),
						}))
					)
				}
			>
				<Text style={styles.value} numberOfLines={1}>
					{current?.label}
				</Text>
			</CardRow>
		</Card>
	);
};

const styles = StyleSheet.create({
	value: { maxWidth: "50%", color: color.secondaryForeground, fontSize: size.small },
});
