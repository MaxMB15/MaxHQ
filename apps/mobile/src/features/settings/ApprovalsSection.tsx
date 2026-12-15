// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Approvals page, as the Mac's Approvals card has it: which device
// watches GitHub for runs that wait for your review, how often it checks,
// which repositories it leaves out, whether phones may approve there, and
// how long a run you answered stays on its card after it ends. Asking
// before answering is the Mac's alone: the phone always asks, in a sheet.
// The device's maxd acts on these,
// so each change saves that device's settings with this part changed;
// picking a device turns its watch on and every other's off. The Mac lets
// this phone change a device's settings only with its switch on for it, so
// without that every control shows but stays off. Whether this phone gets
// the pushes is the Approvals switch under Notifications.

import { useI18n } from "@maxhq/shared/i18n";

import { useState } from "react";
import { StyleSheet, Text } from "react-native";

import type { DeviceId } from "@maxhq/shared/bindings";
import { failureOf } from "@maxhq/shared/data/failure";
import {
	everyInRange,
	everyOptions,
	finishedInRange,
	finishedOptions,
	missingAccessText,
	RUN_GATE_SETTING_WORDS,
	type RunGateFields,
	runGateSettingsOf,
	watchChanges,
	watchDevices,
	watchingDevices,
	watchPick,
	withMuted,
} from "@maxhq/shared/run-gates/settings";
import { deviceName } from "@maxhq/shared/view/select";

import { useServices, useView } from "../../services";
import { color, size } from "../../theme";
import { Button } from "../../ui/Button";
import { Card, CardRow } from "../../ui/Card";
import { Buttons, CardBody, type Note, NoteLine } from "../devices/section";
import { NeedsSwitch, useLetsEach } from "../phone/everything";
import { GatedToggle } from "../test-hosts/parts";
import {
	allDefault,
	AUTO,
	EVERY_RANGE,
	FINISHED_RANGE,
	pickOptions,
	resetChanges,
	savedSettings,
	targetDevice,
	watchOf,
} from "./approval-settings";
import { PresetRow } from "./custom-value";
import { PickRow } from "./device-parts";

export const ApprovalsSection = () => {
	const { t } = useI18n();
	const { source } = useServices();
	const view = useView((s) => s.view);
	const lets = useLetsEach();
	const [note, setNote] = useState<Note | null>(null);
	const target = targetDevice(view);
	const fields = target ? runGateSettingsOf(view, target) : null;
	const watch = watchOf(view, target);
	const pick = watchPick(view);

	/** Saves each device's watch settings in turn, saying how it went. */
	const saveAll = async (
		saves: readonly { readonly device: DeviceId; readonly fields: RunGateFields }[]
	) => {
		if (saves.length === 0) return;
		setNote({ text: t("Saving"), error: false });
		for (const { device, fields: next } of saves) {
			try {
				const failure = failureOf(
					await source.setDeviceSettings(savedSettings(view, device, next))
				);
				if (failure) {
					setNote({
						text: t("{{device}}: {{reason}}", {
							device: deviceName(view, device),
							reason: failure,
						}),
						error: true,
					});
					return;
				}
			} catch {
				setNote({ text: t("Couldn't save it. Try again."), error: true });
				return;
			}
		}
		setNote({ text: t("Saved"), error: false });
	};
	const save = (next: RunGateFields) => {
		if (target) void saveAll([{ device: target, fields: next }]);
	};

	const pickSaves = (picked: string) => watchChanges(view, picked === AUTO ? "auto" : picked);
	// A pick may save on every device that can watch, so each has to take
	// the phone's changes; the rest save on the one device.
	const pickOff = watchDevices(view).some((device) => !lets(device));
	const targetOff = target === null || !lets(target);
	const several = watchingDevices(view).length > 1;
	const missing = missingAccessText(watch);

	if (target === null || fields === null) {
		return (
			<Card title={RUN_GATE_SETTING_WORDS.group} note={RUN_GATE_SETTING_WORDS.groupHint}>
				<CardBody>
					<Text style={styles.hint}>
						{t("No device here can watch for runs that wait yet. Update maxd first.")}
					</Text>
				</CardBody>
			</Card>
		);
	}

	return (
		<>
			<Card title={RUN_GATE_SETTING_WORDS.group} note={RUN_GATE_SETTING_WORDS.groupHint}>
				<PickRow
					label={RUN_GATE_SETTING_WORDS.device}
					sub={RUN_GATE_SETTING_WORDS.deviceHint}
					warn={several ? RUN_GATE_SETTING_WORDS.several : null}
					value={pick}
					options={pickOptions(view)}
					off={pickOff}
					onPick={(picked) => void saveAll(pickSaves(picked))}
				/>
				{missing ? (
					<CardBody>
						<Text style={styles.warn}>{missing}</Text>
					</CardBody>
				) : null}
				<PresetRow
					label={RUN_GATE_SETTING_WORDS.every}
					sub={RUN_GATE_SETTING_WORDS.everyHint}
					value={fields.every_seconds}
					options={everyOptions(fields.every_seconds)}
					range={EVERY_RANGE}
					off={targetOff}
					onSave={(seconds) => save({ ...fields, every_seconds: everyInRange(seconds) })}
				/>
				{allDefault(view) ? null : (
					<CardBody>
						<Buttons>
							<Button
								label={RUN_GATE_SETTING_WORDS.reset}
								small
								disabled={resetChanges(view).some(({ device }) => !lets(device))}
								onPress={() => void saveAll(resetChanges(view))}
							/>
						</Buttons>
					</CardBody>
				)}
				{pickOff || targetOff ? (
					<CardBody>
						<NeedsSwitch />
					</CardBody>
				) : null}
				{note ? (
					<CardBody>
						<NoteLine note={note} />
					</CardBody>
				) : null}
			</Card>
			<Card
				title={RUN_GATE_SETTING_WORDS.answering}
				note={t("{{hint}} On {{device}}.", {
					hint: RUN_GATE_SETTING_WORDS.answeringHint,
					device: deviceName(view, target),
				})}
			>
				<CardRow
					label={RUN_GATE_SETTING_WORDS.phones}
					note={RUN_GATE_SETTING_WORDS.phonesHint}
				>
					<GatedToggle
						label={RUN_GATE_SETTING_WORDS.phones}
						value={fields.phones_approve}
						disabled={targetOff}
						onChange={(on) => save({ ...fields, phones_approve: on })}
					/>
				</CardRow>
				<PresetRow
					label={RUN_GATE_SETTING_WORDS.finished}
					sub={RUN_GATE_SETTING_WORDS.finishedHint}
					value={fields.finished_minutes}
					options={finishedOptions(fields.finished_minutes)}
					range={FINISHED_RANGE}
					off={targetOff}
					onSave={(minutes) =>
						save({ ...fields, finished_minutes: finishedInRange(minutes) })
					}
				/>
			</Card>
			<Card
				title={RUN_GATE_SETTING_WORDS.repos}
				note={t("{{hint}} On {{device}}.", {
					hint: RUN_GATE_SETTING_WORDS.reposHint,
					device: deviceName(view, target),
				})}
			>
				{watch && watch.repos.length > 0 ? (
					watch.repos.map((repo) => (
						<CardRow
							key={`${repo.host}/${repo.repo}`}
							label={repo.repo}
							note={
								repo.muted
									? RUN_GATE_SETTING_WORDS.muted
									: repo.environments.join(", ")
							}
						>
							<GatedToggle
								label={t("Mute {{repo}}", { repo: repo.repo })}
								value={repo.muted}
								disabled={targetOff}
								onChange={(muted) =>
									save(withMuted(fields, repo.host, repo.repo, muted))
								}
							/>
						</CardRow>
					))
				) : (
					<CardBody>
						<Text style={styles.hint}>{RUN_GATE_SETTING_WORDS.noRepos}</Text>
					</CardBody>
				)}
			</Card>
		</>
	);
};

const styles = StyleSheet.create({
	hint: { color: color.mutedForeground, fontSize: size.meta },
	warn: { color: color.connectingText, fontSize: size.meta },
});
