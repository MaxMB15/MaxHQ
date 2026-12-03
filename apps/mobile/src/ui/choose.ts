// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A short list of choices in a sheet: the system's own on iOS, and on
// Android, whose alert holds three buttons at most, the app's sheet with
// every choice (ChooseSheet). Back or a tap outside closes it as Cancel
// would. `confirm` asks before something that can't be undone, and `answer`
// asks between two answers.

import { t } from "@maxhq/shared/i18n";

import { ActionSheetIOS, Alert, Platform } from "react-native";

import { ask, type Choice } from "./choose-sheet";

export type { Choice };

/** Shows `choices` under `title` and `message`; a pick runs its `pick`, Cancel nothing. */
export const choose = (title: string, choices: readonly Choice[], message?: string): void => {
	if (Platform.OS === "ios") {
		ActionSheetIOS.showActionSheetWithOptions(
			{
				title,
				message,
				options: [...choices.map((c) => c.label), t("Cancel")],
				cancelButtonIndex: choices.length,
				destructiveButtonIndex: choices.flatMap((c, i) => (c.destructive ? [i] : [])),
				disabledButtonIndices: choices.flatMap((c, i) => (c.disabled ? [i] : [])),
			},
			(index) => choices[index]?.pick()
		);
		return;
	}
	ask(title, choices, message);
};

/** Asks `question` with Cancel and a red `action`; a tap on `action` runs `run`. */
export const confirm = (
	question: { readonly title: string; readonly detail: string },
	action: string,
	run: () => void
): void =>
	Alert.alert(
		question.title,
		question.detail,
		[
			{ text: t("Cancel"), style: "cancel" },
			{ text: action, style: "destructive", onPress: run },
		],
		{ cancelable: true }
	);

/**
 * Asks `question` with its `other` answer and a red `action`, and gives
 * which you tapped, or null when Android's alert is dismissed.
 */
export const answer = (question: {
	readonly title: string;
	readonly detail: string;
	readonly action: string;
	readonly other: string;
}): Promise<"action" | "other" | null> =>
	new Promise((resolve) =>
		Alert.alert(
			question.title,
			question.detail,
			[
				{ text: question.other, onPress: () => resolve("other") },
				{ text: question.action, style: "destructive", onPress: () => resolve("action") },
			],
			{ cancelable: true, onDismiss: () => resolve(null) }
		)
	);
