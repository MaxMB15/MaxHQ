// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The small dialog that sets an agent's effort level, on the slider the
// desktop's composer opens: the levels its model takes, low to high, with
// the one its model runs at when told none marked Default. A pick applies
// at once and the dialog stays open, as the desktop's popover does, so a
// drag or VoiceOver's swipes can move on to another level. Done, a tap
// outside or VoiceOver's escape closes it.

import { useI18n } from "@maxhq/shared/i18n";

import { StyleSheet, Text } from "react-native";

import { size } from "../../theme";
import { Button } from "../../ui/Button";
import { FormDialog } from "../../ui/FormDialog";
import { StepSlider } from "../../ui/StepSlider";
import type { EffortPick } from "./more";

export const EffortDialog = ({
	pick,
	onPick,
	close,
}: {
	/** What to show, or null while it's closed. */
	pick: EffortPick | null;
	onPick: (effort: string) => void;
	close: () => void;
}) => {
	const { t } = useI18n();
	return (
		<FormDialog
			open={pick !== null}
			title={t("Effort")}
			note={<Text style={styles.message}>{pick?.message}</Text>}
			gap={12}
			tapCloses
			onClose={close}
		>
			<StepSlider
				label={t("Effort")}
				stops={pick?.levels ?? []}
				value={pick?.current ?? ""}
				onPick={onPick}
			/>
			<Button label={t("Done")} onPress={close} />
		</FormDialog>
	);
};

const styles = StyleSheet.create({
	message: { fontSize: size.meta },
});
