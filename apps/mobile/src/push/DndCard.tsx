// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Do Not Disturb card under the notification switches, on Android:
// whether prompts sound through Do Not Disturb, what allowing it gives
// MaxHQ, and the two system pages that change it. Coming back to the app
// makes the channels again, so access granted meanwhile takes effect, and
// reads the prompts channel back.

import { useI18n } from "@maxhq/shared/i18n";

import Constants from "expo-constants";
import { useEffect, useState } from "react";
import { AppState, Linking } from "react-native";

import { PUSH_KINDS } from "@maxhq/shared/push/push";

import { Buttons, CardBody, Muted } from "../features/devices/section";
import { Button } from "../ui/Button";
import { Card, CardRow } from "../ui/Card";
import { makeChannels, PROMPT_CHANNEL, promptsThroughDnd } from "./channels";
import { channelSettings, DND_ACCESS, dndAccessNote, dndNote, type SettingsIntent } from "./dnd";

const open = (intent: SettingsIntent) =>
	void Linking.sendIntent(intent.action, [...intent.extras]).catch(() => Linking.openSettings());

export const DndCard = () => {
	const { t } = useI18n();
	const [through, setThrough] = useState<boolean | null>(null);
	useEffect(() => {
		const check = () =>
			void makeChannels()
				.catch(() => undefined)
				.then(promptsThroughDnd)
				.catch(() => false)
				.then(setThrough);
		check();
		const sub = AppState.addEventListener("change", (state) => {
			if (state === "active") check();
		});
		return () => sub.remove();
	}, []);
	const app = Constants.expoConfig?.android?.package;
	const channel = PUSH_KINDS.find((push) => push.kind === PROMPT_CHANNEL)?.label ?? "";
	return (
		<Card title={t("Do Not Disturb")} note={t("For the {{channel}} channel", { channel })}>
			<CardRow label={t("Sound through Do Not Disturb")} note={dndNote(through)}>
				{through === false ? (
					<Button label={t("Allow")} small onPress={() => open(DND_ACCESS)} />
				) : null}
			</CardRow>
			<CardBody>
				<Muted>{dndAccessNote(channel)}</Muted>
				{app ? (
					<Buttons>
						<Button
							label={t("Channel settings")}
							tone="link"
							small
							onPress={() => open(channelSettings(app, PROMPT_CHANNEL))}
						/>
					</Buttons>
				) : null}
			</CardBody>
		</Card>
	);
};
