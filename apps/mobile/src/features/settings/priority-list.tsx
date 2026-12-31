// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Priority lists, as the desktop edits them: a device's, with the rules
// every list there goes by, and a project's own on a device. Each step has
// its account, model and effort level, moves up and down, and goes. Every
// change saves at once.

import { useState } from "react";
import { StyleSheet, Text } from "react-native";

import type {
	DeviceId,
	ProjectId,
	RouteStep,
	RoutingSettings,
	Timestamp,
} from "@maxhq/shared/bindings";
import type { Note } from "@maxhq/shared/data/failure";
import { useI18n } from "@maxhq/shared/i18n";
import { useNow } from "@maxhq/shared/lib/clock";
import {
	addOptions,
	type FilledRouting,
	filledRouting,
	keepOptions,
	listKind,
	listKinds,
	listsOn,
	movesOptions,
	ownFrom,
	pickedSteps,
	PRIORITY_WORDS,
	projectSteps,
	roomOptions,
	saveProjectSteps,
	stayOptions,
	stepRows,
	firstPlans,
	withAccount,
	withChoice,
	withMoved,
	without,
} from "@maxhq/shared/settings/priority-list";
import type { ViewState } from "@maxhq/shared/view/replica";
import { deviceName } from "@maxhq/shared/view/select";
import { isLive } from "@maxhq/shared/workspaces/state";

import { useServices } from "../../services";
import { color, size } from "../../theme";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { Buttons, CardBody } from "../devices/section";
import { useLetsPhone } from "../phone/everything";
import { Picker } from "../tasks/Picker";
import { type CardProps, isOff, PartNote, PickRow, SwitchRow } from "./device-parts";

const Steps = ({
	view,
	device,
	steps,
	now,
	off,
	onSave,
}: {
	view: ViewState;
	device: DeviceId;
	steps: readonly RouteStep[];
	now: number;
	off: boolean;
	onSave: (steps: RouteStep[]) => void;
}) => {
	useI18n();
	const rows = stepRows(view, steps, now);
	const more = addOptions(view, device, steps);
	return (
		<>
			{rows.map((row, at) => (
				<CardBody key={row.key}>
					<Text style={styles.name}>{`${at + 1}. ${row.name}`}</Text>
					{row.note ? <Text style={styles.note}>{row.note}</Text> : null}
					<Picker
						label={PRIORITY_WORDS.model}
						value={row.model}
						options={row.models}
						disabled={off}
						onChange={(model) => onSave(withChoice(steps, at, { model }))}
					/>
					{row.efforts.length > 0 ? (
						<Picker
							label={PRIORITY_WORDS.effort}
							value={row.effort}
							options={row.efforts}
							disabled={off}
							onChange={(effort) => onSave(withChoice(steps, at, { effort }))}
						/>
					) : null}
					{row.whens.length > 0 ? (
						<Picker
							label={PRIORITY_WORDS.when}
							value={row.when}
							options={row.whens}
							disabled={off}
							onChange={(when) =>
								onSave(withChoice(steps, at, { spare: when === "spare" }))
							}
						/>
					) : null}
					<Buttons>
						<Button
							label={PRIORITY_WORDS.up}
							small
							disabled={off || at === 0}
							onPress={() => onSave(withMoved(steps, at, -1))}
						/>
						<Button
							label={PRIORITY_WORDS.down}
							small
							disabled={off || at === rows.length - 1}
							onPress={() => onSave(withMoved(steps, at, 1))}
						/>
						<Button
							label={PRIORITY_WORDS.drop}
							small
							disabled={off}
							onPress={() => onSave(without(steps, at))}
						/>
					</Buttons>
				</CardBody>
			))}
			<CardBody>
				{more.length > 0 ? (
					<Picker
						label={PRIORITY_WORDS.add}
						value=""
						options={more}
						disabled={off}
						onChange={(id) => {
							const account = view.tables.account.get(id);
							if (account) onSave(withAccount(view, steps, account));
						}}
					/>
				) : rows.length === 0 ? (
					<Text style={styles.sub}>{PRIORITY_WORDS.nothing}</Text>
				) : null}
			</CardBody>
		</>
	);
};

/** A device's list and the rules every list there goes by. */
export const PriorityListCard = ({ view, device, name, lets, why, saver }: CardProps) => {
	const { t } = useI18n();
	const { save, noteFor } = saver;
	const shown = filledRouting(saver.shown.routing);
	const off = isOff(why.routing, lets);
	const first = firstPlans(view, device);
	const set = (change: Partial<RoutingSettings>) =>
		void save("routing", { routing: { ...shown, ...change } });
	return (
		<Card
			title={PRIORITY_WORDS.title}
			note={PRIORITY_WORDS.hint}
			label={t("Priority list on {{name}}", { name })}
		>
			<SwitchRow
				label={PRIORITY_WORDS.on}
				sub={why.routing ?? PRIORITY_WORDS.onHint}
				value={shown.on}
				off={off}
				onChange={(on) => set({ on })}
			/>
			{shown.steps.length === 0 && first.length > 0 ? (
				<CardBody>
					<Buttons>
						{first.map(({ account, label, steps }) => (
							<Button
								key={account}
								label={label}
								small
								disabled={off}
								onPress={() => set({ on: true, steps })}
							/>
						))}
					</Buttons>
				</CardBody>
			) : null}
			<PartNote note={noteFor("routing")} />
			{shown.on ? (
				<Rules view={view} device={device} shown={shown} off={off} set={set} />
			) : null}
		</Card>
	);
};

/** The device's steps and rules, once lists are on. */
const Rules = ({
	view,
	device,
	shown,
	off,
	set,
}: {
	view: ViewState;
	device: DeviceId;
	shown: FilledRouting;
	off: boolean;
	set: (change: Partial<RoutingSettings>) => void;
}) => {
	useI18n();
	const now = useNow(30_000);
	return (
		<>
			<CardBody>
				<Text style={styles.sub}>{PRIORITY_WORDS.intro}</Text>
				<Text style={styles.sub}>{PRIORITY_WORDS.same}</Text>
			</CardBody>
			<Steps
				view={view}
				device={device}
				steps={shown.steps}
				now={now}
				off={off}
				onSave={(steps) => set({ steps })}
			/>
			<PickRow
				label={PRIORITY_WORDS.keep}
				sub={PRIORITY_WORDS.keepHint}
				value={String(shown.keep_percent)}
				options={keepOptions(shown.keep_percent)}
				off={off}
				onPick={(value) => set({ keep_percent: Number(value) })}
			/>
			<PickRow
				label={PRIORITY_WORDS.room}
				sub={PRIORITY_WORDS.roomHint}
				value={String(shown.room_percent)}
				options={roomOptions(shown.room_percent)}
				off={off}
				onPick={(value) => set({ room_percent: Number(value) })}
			/>
			<PickRow
				label={PRIORITY_WORDS.stay}
				sub={PRIORITY_WORDS.stayHint}
				value={String(shown.stay_minutes)}
				options={stayOptions(shown.stay_minutes)}
				off={off}
				onPick={(value) => set({ stay_minutes: Number(value) })}
			/>
			<PickRow
				label={PRIORITY_WORDS.moves}
				sub={PRIORITY_WORDS.movesHint}
				value={String(shown.moves_a_day)}
				options={movesOptions(shown.moves_a_day)}
				off={off}
				onPick={(value) => set({ moves_a_day: Number(value) })}
			/>
			<SwitchRow
				label={PRIORITY_WORDS.notify}
				sub={PRIORITY_WORDS.notifyHint}
				value={shown.notify}
				off={off}
				onChange={(notify) => set({ notify })}
			/>
		</>
	);
};

/** The list a project's agents go by on one device, or nothing while its `maxd` moves none. */
export const ProjectPriorityList = ({
	project,
	device,
	view,
	now,
}: {
	project: ProjectId;
	device: DeviceId;
	view: ViewState;
	now: Timestamp;
}) => {
	const { t } = useI18n();
	const { source } = useServices();
	const lets = useLetsPhone(device);
	const [note, setNote] = useState<Note | null>(null);
	if (!listsOn(view, device)) return null;
	const name = deviceName(view, device);
	const live = isLive(view, device, now);
	const off = !live || !lets;
	const steps = projectSteps(view, project, device);
	const save = async (next: RouteStep[] | null) => {
		setNote({ text: t("Saving"), error: false });
		const failure = await saveProjectSteps(source, project, device, next);
		setNote(
			failure === null
				? { text: t("Saved"), error: false, passing: true }
				: { text: failure, error: true }
		);
	};
	return (
		<Card title={t("Priority list on {{name}}", { name })}>
			<PickRow
				label={PRIORITY_WORDS.title}
				sub={live ? PRIORITY_WORDS.intro : t("Connect to {{name}} to change it", { name })}
				value={listKind(steps)}
				options={listKinds(view, device, name)}
				off={off}
				note={note}
				onPick={(kind) =>
					void save(pickedSteps(view, device, kind, ownFrom(view, project, device)))
				}
			/>
			{steps !== null && steps.length > 0 ? (
				<Steps
					view={view}
					device={device}
					steps={steps}
					now={now}
					off={off}
					onSave={(next) => void save(next)}
				/>
			) : null}
		</Card>
	);
};

const styles = StyleSheet.create({
	name: { color: color.foreground, fontSize: size.body, fontWeight: "600" },
	note: { color: color.busyText, fontSize: size.meta },
	sub: { color: color.mutedForeground, fontSize: size.meta },
});
